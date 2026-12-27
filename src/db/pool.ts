import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { getEnv } from '../config/env.js';

let pool: Pool | null = null;

const TRANSIENT_PG_CODES = new Set([
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08004', // sqlserver_rejected_establishment_of_sqlconnection
  '08006', // connection_failure
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
]);

export function isTransientPgError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string; cause?: unknown };
  if (e.code && TRANSIENT_PG_CODES.has(e.code)) return true;

  const msg = String(e.message ?? '');
  if (
    msg.includes('ECONNRESET') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('EPIPE') ||
    msg.includes('Connection terminated') ||
    msg.includes('Client network socket disconnected') ||
    msg.includes('terminating connection due to administrator command') ||
    msg.includes('Cannot use a pool after calling end') ||
    msg.includes('timeout exceeded when trying to connect')
  ) {
    return true;
  }

  if (e.cause && e.cause !== err) {
    return isTransientPgError(e.cause);
  }
  return false;
}

export async function resetPool(reason?: string, waitForEnd = false): Promise<void> {
  const existing = pool;
  pool = null;
  if (existing) {
    if (reason) {
      console.warn(`Resetting Postgres pool (${reason})`);
    }
    const endPromise = existing.end().catch(() => undefined);
    if (waitForEnd) {
      await endPromise;
    }
  }
}

export function getPool(): Pool {
  if (pool) return pool;
  const { DATABASE_URL } = getEnv();
  const isLocal =
    DATABASE_URL.includes('localhost') ||
    DATABASE_URL.includes('127.0.0.1');

  const created = new Pool({
    connectionString: DATABASE_URL,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 6,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 20_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });

  const origQuery = created.query.bind(created) as (...args: unknown[]) => Promise<unknown>;
  created.query = (async (...args: unknown[]) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        if (attempt === 0 && pool === created) {
          return await origQuery(...args);
        }
        // After a transient disconnect reset, route retry through the fresh active pool.
        const active = getPool();
        const runner = active === created ? origQuery : (active.query.bind(active) as (...a: unknown[]) => Promise<unknown>);
        return await runner(...args);
      } catch (err) {
        if (!isTransientPgError(err) || attempt === 2) {
          throw err;
        }
        await resetPool(`transient query error: ${(err as Error).message}`);
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
  }) as typeof created.query;

  created.on('error', (err) => {
    console.warn('Postgres pool background client error:', err.message);
    if (pool === created && isTransientPgError(err)) {
      void resetPool('background idle disconnect');
    }
  });

  pool = created;
  return created;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<T[]> {
  const result = await getPool().query<T>(text, params);
  return result.rows;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      client = await getPool().connect();
      await client.query('BEGIN');
      break;
    } catch (err) {
      if (client) {
        client.release(true);
        client = null;
      }
      if (!isTransientPgError(err) || attempt === 2) {
        throw err;
      }
      await resetPool(`transient transaction start error: ${(err as Error).message}`);
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }

  if (!client) {
    throw new Error('Failed to acquire database client for transaction.');
  }

  let discardClient = false;
  try {
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    if (isTransientPgError(err)) {
      discardClient = true;
    }
    await client.query('ROLLBACK').catch(() => {
      discardClient = true;
    });
    throw err;
  } finally {
    client.release(discardClient);
  }
}

export async function closePool(): Promise<void> {
  await resetPool(undefined, true);
}
