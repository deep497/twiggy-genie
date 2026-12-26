import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { getEnv } from '../config/env.js';
import { getPool, withTransaction } from '../db/pool.js';
import { resolveCityCoordinates } from './cities.js';
import { AppError } from './errors.js';
import { DIETS, type Diet, isValidDiet, normalizeAllergenList } from './safety.js';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  is_eval: boolean;
  created_at: string;
}

export interface ProfileRecord {
  user_id: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  default_budget: number;
  updated_at: string;
}

export interface AuthSession {
  token: string;
  user: UserRecord;
  profile: ProfileRecord;
}

function getJwtSecretKey(): Uint8Array {
  return new TextEncoder().encode(getEnv().JWT_SECRET);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => {
      if (err) reject(err);
      else resolve(buf);
    });
  });
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [salt, hexKey] = storedHash.split(':');
  if (!salt || !hexKey) return false;
  const expected = Buffer.from(hexKey, 'hex');
  const actual = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => {
      if (err) reject(err);
      else resolve(buf);
    });
  });
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export async function signUserToken(
  userId: string,
  expiresIn: string = '7d',
): Promise<string> {
  return new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer('twiggy-genie')
    .setAudience('twiggy-api')
    .setExpirationTime(expiresIn)
    .sign(getJwtSecretKey());
}

export async function verifyUserToken(token: string): Promise<{ userId: string }> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecretKey(), {
      issuer: 'twiggy-genie',
      audience: 'twiggy-api',
    });
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is missing subject.');
    }
    return { userId: payload.sub };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token.');
  }
}

export interface SignupInput {
  email: string;
  password: string;
  name: string;
  city: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number;
}

export async function signupUser(input: SignupInput): Promise<AuthSession> {
  const email = input.email.trim().toLowerCase();
  const diet: Diet = input.diet ?? 'veg';
  if (!isValidDiet(diet)) {
    throw new AppError(400, 'INVALID_DIET', `Diet must be one of: ${DIETS.join(', ')}`);
  }

  let resolvedCity;
  try {
    resolvedCity = resolveCityCoordinates(input.city);
  } catch (err) {
    throw new AppError(400, 'INVALID_CITY', (err as Error).message);
  }

  const lat = input.lat ?? resolvedCity.lat;
  const lng = input.lng ?? resolvedCity.lng;
  const address = input.address?.trim() || `${resolvedCity.city} City Center`;
  const allergens = normalizeAllergenList(input.allergens);
  const defaultBudget = input.defaultBudget ?? 500;
  const passwordHash = await hashPassword(input.password);

  try {
    const result = await withTransaction(async (client) => {
      const userRes = await client.query<UserRecord>(
        `
        INSERT INTO users (email, password_hash, name, is_eval)
        VALUES ($1, $2, $3, FALSE)
        RETURNING id, email, name, is_eval, created_at
        `,
        [email, passwordHash, input.name.trim()],
      );
      const user = userRes.rows[0]!;

      const profileRes = await client.query<ProfileRecord>(
        `
        INSERT INTO profiles (user_id, city, address, lat, lng, diet, allergens, default_budget)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING user_id, city, address, lat, lng, diet, allergens, default_budget, updated_at
        `,
        [user.id, resolvedCity.city, address, lat, lng, diet, allergens, defaultBudget],
      );
      return { user, profile: profileRes.rows[0]! };
    });

    const token = await signUserToken(result.user.id, '7d');
    return { token, ...result };
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }
    throw err;
  }
}

export async function loginUser(emailInput: string, password: string): Promise<AuthSession> {
  const email = emailInput.trim().toLowerCase();
  const pool = getPool();
  const userRes = await pool.query<UserRecord & { password_hash: string }>(
    `SELECT id, email, name, is_eval, password_hash, created_at FROM users WHERE email = $1`,
    [email],
  );
  const row = userRes.rows[0];
  if (!row) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const profileRes = await pool.query<ProfileRecord>(
    `SELECT user_id, city, address, lat, lng, diet, allergens, default_budget, updated_at FROM profiles WHERE user_id = $1`,
    [row.id],
  );
  const profile = profileRes.rows[0];
  if (!profile) {
    throw new AppError(500, 'PROFILE_MISSING', 'User profile not found.');
  }

  const token = await signUserToken(row.id, '7d');
  return {
    token,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      is_eval: row.is_eval,
      created_at: row.created_at,
    },
    profile,
  };
}

export async function getUserWithProfile(
  userId: string,
): Promise<{ user: UserRecord; profile: ProfileRecord }> {
  const pool = getPool();
  const res = await pool.query<
    UserRecord & Omit<ProfileRecord, 'user_id'> & { profile_user_id: string }
  >(
    `
    SELECT
      u.id, u.email, u.name, u.is_eval, u.created_at,
      p.user_id AS profile_user_id, p.city, p.address, p.lat, p.lng,
      p.diet, p.allergens, p.default_budget, p.updated_at
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.id = $1
    `,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
  }
  return {
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      is_eval: row.is_eval,
      created_at: row.created_at,
    },
    profile: {
      user_id: row.profile_user_id,
      city: row.city,
      address: row.address,
      lat: row.lat,
      lng: row.lng,
      diet: row.diet,
      allergens: row.allergens,
      default_budget: row.default_budget,
      updated_at: row.updated_at,
    },
  };
}

export interface UpdateProfileInput {
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number;
}

export async function updateUserProfile(
  userId: string,
  input: UpdateProfileInput,
): Promise<{ user: UserRecord; profile: ProfileRecord }> {
  const existing = await getUserWithProfile(userId);

  let city = existing.profile.city;
  let lat = existing.profile.lat;
  let lng = existing.profile.lng;

  if (input.city !== undefined) {
    let resolved;
    try {
      resolved = resolveCityCoordinates(input.city);
    } catch (err) {
      throw new AppError(400, 'INVALID_CITY', (err as Error).message);
    }
    city = resolved.city;
    lat = input.lat ?? resolved.lat;
    lng = input.lng ?? resolved.lng;
  } else {
    if (input.lat !== undefined) lat = input.lat;
    if (input.lng !== undefined) lng = input.lng;
  }

  const diet = input.diet ?? existing.profile.diet;
  if (!isValidDiet(diet)) {
    throw new AppError(400, 'INVALID_DIET', `Diet must be one of: ${DIETS.join(', ')}`);
  }

  const allergens =
    input.allergens !== undefined
      ? normalizeAllergenList(input.allergens)
      : existing.profile.allergens;
  const address = input.address !== undefined ? input.address.trim() : existing.profile.address;
  const defaultBudget = input.defaultBudget ?? existing.profile.default_budget;
  const name = input.name !== undefined ? input.name.trim() : existing.user.name;

  await withTransaction(async (client) => {
    if (input.name !== undefined) {
      await client.query(`UPDATE users SET name = $1, updated_at = NOW() WHERE id = $2`, [
        name,
        userId,
      ]);
    }
    await client.query(
      `
      UPDATE profiles
      SET city = $1, address = $2, lat = $3, lng = $4, diet = $5, allergens = $6,
          default_budget = $7, updated_at = NOW()
      WHERE user_id = $8
      `,
      [city, address, lat, lng, diet, allergens, defaultBudget, userId],
    );
  });

  return getUserWithProfile(userId);
}

export interface EvalTokenInput {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
}

export async function createEvalUserAndToken(
  input: EvalTokenInput,
): Promise<{ token: string; userId: string; profile: ProfileRecord }> {
  if (!isValidDiet(input.diet)) {
    throw new AppError(400, 'INVALID_DIET', `Diet must be one of: ${DIETS.join(', ')}`);
  }

  let resolvedCity;
  try {
    resolvedCity = resolveCityCoordinates(input.city);
  } catch (err) {
    throw new AppError(400, 'INVALID_CITY', (err as Error).message);
  }

  const allergens = normalizeAllergenList(input.allergens);
  const budget = input.budget ?? 500;
  const randomId = crypto.randomUUID();
  const email = `eval-${randomId}@eval.twiggy.local`;
  const passwordHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  const address = `${resolvedCity.city} Central`;

  const profile = await withTransaction(async (client) => {
    const userRes = await client.query<{ id: string }>(
      `
      INSERT INTO users (email, password_hash, name, is_eval)
      VALUES ($1, $2, $3, TRUE)
      RETURNING id
      `,
      [email, passwordHash, `Eval User (${resolvedCity.city})`],
    );
    const userId = userRes.rows[0]!.id;

    const profileRes = await client.query<ProfileRecord>(
      `
      INSERT INTO profiles (user_id, city, address, lat, lng, diet, allergens, default_budget)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING user_id, city, address, lat, lng, diet, allergens, default_budget, updated_at
      `,
      [
        userId,
        resolvedCity.city,
        address,
        resolvedCity.lat,
        resolvedCity.lng,
        input.diet,
        allergens,
        budget,
      ],
    );
    return profileRes.rows[0]!;
  });

  const token = await signUserToken(profile.user_id, '24h');
  return {
    token,
    userId: profile.user_id,
    profile,
  };
}
