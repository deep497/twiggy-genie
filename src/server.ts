import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { closePool } from './db/pool.js';
import type { McpSessionManager } from './mcp/httpHandler.js';

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === 'EADDRINUSE' || code === 'EACCES') {
    process.exit(1);
  }
});

const env = getEnv();
const app = createApp();

const server = app.listen(env.PORT, '0.0.0.0', () => {
  const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  console.log(`Twiggy Genie server listening on http://0.0.0.0:${env.PORT} (rss=${rssMb}MB)`);
});

// Keep sockets open longer than Render/Cloudflare upstream keep-alive to prevent mid-request 502s.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down...`);

  const forceTimer = setTimeout(() => {
    console.error('Forced exit after shutdown timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  const mcpManager = app.locals.mcpManager as McpSessionManager | undefined;
  if (mcpManager) {
    await mcpManager.closeAll();
  }
  server.close(async () => {
    await closePool();
    clearTimeout(forceTimer);
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
