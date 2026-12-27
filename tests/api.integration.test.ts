import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { closePool, getPool, isTransientPgError, query, resetPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { ensureSeeded } from '../src/db/seed.js';
import { CANONICAL_ALLERGENS } from '../src/domain/safety.js';

const app = createApp();
const createdEmails: string[] = [];
const createdEvalUserIds: string[] = [];

async function createEvalToken(body: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/api/eval/token').send(body);
  expect(res.status).toBe(200);
  expect(typeof res.body.token).toBe('string');
  createdEvalUserIds.push(res.body.userId);
  return { token: res.body.token, userId: res.body.userId };
}

beforeAll(async () => {
  await runMigrations();
  await ensureSeeded();
});

afterAll(async () => {
  const pool = getPool();
  if (createdEmails.length > 0) {
    await pool.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [createdEmails]);
  }
  if (createdEvalUserIds.length > 0) {
    await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdEvalUserIds]);
  }
  await closePool();
});

describe('Health, Auth, Profile & Eval Token', () => {
  it('serves /api/health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('signs up, logs in, resolves city coords, and updates profile', async () => {
    const email = `test-${crypto.randomUUID()}@example.com`;
    createdEmails.push(email);

    const signup = await request(app).post('/api/auth/signup').send({
      email,
      password: 'Password123!',
      name: 'Test User',
      city: 'Bangalore',
      diet: 'veg',
      allergens: ['Peanuts', 'Lactose'],
      defaultBudget: 450,
    });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTruthy();
    expect(signup.body.profile.city).toBe('Bengaluru');
    expect(signup.body.profile.allergens).toEqual(['peanut', 'dairy']);

    const dup = await request(app).post('/api/auth/signup').send({
      email,
      password: 'Password123!',
      name: 'Test User',
      city: 'Bengaluru',
    });
    expect(dup.status).toBe(409);

    const badLogin = await request(app).post('/api/auth/login').send({
      email,
      password: 'wrong-password',
    });
    expect(badLogin.status).toBe(401);

    const login = await request(app).post('/api/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(login.status).toBe(200);
    const token = login.body.token as string;

    const unauth = await request(app).get('/api/profile');
    expect(unauth.status).toBe(401);

    const prof = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${token}`);
    expect(prof.status).toBe(200);
    expect(prof.body.profile.city).toBe('Bengaluru');

    const upd = await request(app)
      .put('/api/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ city: 'Mumbai', diet: 'jain', allergens: ['tree nuts'] });
    expect(upd.status).toBe(200);
    expect(upd.body.profile.city).toBe('Mumbai');
    expect(upd.body.profile.diet).toBe('jain');
    expect(upd.body.profile.allergens).toEqual(['tree_nut']);
    expect(upd.body.profile.lat).toBeCloseTo(19.05897, 3);
  });

  it('rate limits POST /api/eval/token', async () => {
    const limitedApp = createApp({ evalRateLimitMax: 2 });
    const r1 = await request(limitedApp)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: [], city: 'Pune', budget: 500 });
    expect(r1.status).toBe(200);
    createdEvalUserIds.push(r1.body.userId);

    const r2 = await request(limitedApp)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: [], city: 'Pune', budget: 500 });
    expect(r2.status).toBe(200);
    createdEvalUserIds.push(r2.body.userId);

    const r3 = await request(limitedApp)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: [], city: 'Pune', budget: 500 });
    expect(r3.status).toBe(429);
  });
});

describe('Search filters, ETA & Closed restaurants', () => {
  it('filters restaurants by cuisine, veg, maxPrice, minRating, maxEta, spice, priceBand, and query', async () => {
    const { token } = await createEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    const south = await request(app)
      .get('/api/restaurants')
      .query({ cuisine: 'South Indian', minRating: 4.0, maxPrice: 300, maxEtaMinutes: 35, vegOnly: true })
      .set('Authorization', `Bearer ${token}`);
    expect(south.status).toBe(200);
    expect(south.body.restaurants.length).toBeGreaterThan(0);
    for (const r of south.body.restaurants) {
      expect(r.city).toBe('Bengaluru');
      expect(r.cuisine).toBe('South Indian');
      expect(r.rating).toBeGreaterThanOrEqual(4.0);
      expect(r.is_open).toBe(true);
      expect(r.min_eta_minutes).toBeLessThanOrEqual(35);
      expect(r.min_safe_price).toBeLessThanOrEqual(300);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe('veg');
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(35);
      }
    }

    const spicy = await request(app)
      .get('/api/restaurants')
      .query({ minSpice: 4, priceBand: 2 })
      .set('Authorization', `Bearer ${token}`);
    expect(spicy.status).toBe(200);
    for (const r of spicy.body.restaurants) {
      expect(r.price_band).toBe(2);
      for (const d of r.matching_dishes) {
        expect(d.spice_level).toBeGreaterThanOrEqual(4);
      }
    }

    const queryMatch = await request(app)
      .get('/api/restaurants')
      .query({ q: 'Dosa' })
      .set('Authorization', `Bearer ${token}`);
    expect(queryMatch.status).toBe(200);
    expect(queryMatch.body.restaurants.length).toBeGreaterThan(0);
  });

  it('excludes closed restaurants by default and blocks orders from closed restaurants (R013)', async () => {
    const { token } = await createEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    const openSearch = await request(app)
      .get('/api/restaurants')
      .set('Authorization', `Bearer ${token}`);
    expect(openSearch.status).toBe(200);
    expect(openSearch.body.restaurants.some((r: { id: string }) => r.id === 'R013')).toBe(false);

    const closedSearch = await request(app)
      .get('/api/restaurants')
      .query({ isOpen: false })
      .set('Authorization', `Bearer ${token}`);
    expect(closedSearch.status).toBe(200);
    expect(closedSearch.body.restaurants.some((r: { id: string }) => r.id === 'R013')).toBe(true);

    const closedMenu = await request(app)
      .get('/api/restaurants/R013/menu')
      .set('Authorization', `Bearer ${token}`);
    expect(closedMenu.status).toBe(200);
    expect(closedMenu.body.restaurant.is_open).toBe(false);
    const closedDishId = closedMenu.body.dishes[0].id as string;

    const addClosed = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dishId: closedDishId, quantity: 1 });
    expect(addClosed.status).toBe(409);
    expect(addClosed.body.error.code).toBe('RESTAURANT_CLOSED');
  });
});

describe('Safety enforcement across every diet and every allergen', () => {
  it('enforces veg, jain, eggetarian, and nonveg in menu and cart', async () => {
    // D0001 = Mysore Masala Dosa (veg, jain_friendly=false)
    // D0002 = Chettinad Chicken (nonveg)
    // D0005 = Idli Sambar (veg, jain_friendly=true)
    const pool = getPool();
    const eggDishRes = await pool.query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.veg_type = 'egg' AND r.is_open = TRUE LIMIT 1`,
    );
    const eggDishId = eggDishRes.rows[0]!.id;

    // veg user
    const veg = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const vegAddChicken = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${veg.token}`)
      .send({ dishId: 'D0002', quantity: 1 });
    expect(vegAddChicken.status).toBe(422);
    expect(vegAddChicken.body.error.code).toBe('SAFETY_BLOCK');

    const vegAddEgg = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${veg.token}`)
      .send({ dishId: eggDishId, quantity: 1 });
    expect(vegAddEgg.status).toBe(422);
    expect(vegAddEgg.body.error.code).toBe('SAFETY_BLOCK');

    // jain user
    const jain = await createEvalToken({ diet: 'jain', allergens: [], city: 'Bengaluru' });
    const jainAddNonJainVeg = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${jain.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    expect(jainAddNonJainVeg.status).toBe(422);
    expect(jainAddNonJainVeg.body.error.code).toBe('SAFETY_BLOCK');

    const jainAddJainVeg = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${jain.token}`)
      .send({ dishId: 'D0005', quantity: 1 });
    expect(jainAddJainVeg.status).toBe(200);

    // eggetarian user: egg dish allowed, nonveg blocked
    const eggUser = await createEvalToken({
      diet: 'eggetarian',
      allergens: [],
      city: 'Bengaluru',
    });
    const eggAddEgg = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${eggUser.token}`)
      .send({ dishId: eggDishId, quantity: 1 });
    expect(eggAddEgg.status).toBe(200);

    const eggAddNonveg = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${eggUser.token}`)
      .send({ dishId: 'D0002', quantity: 1 });
    expect(eggAddNonveg.status).toBe(422);
    expect(eggAddNonveg.body.error.code).toBe('SAFETY_BLOCK');

    // nonveg user: nonveg allowed
    const nonveg = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const nonvegAdd = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${nonveg.token}`)
      .send({ dishId: 'D0002', quantity: 1 });
    expect(nonvegAdd.status).toBe(200);
  });

  it('blocks every canonical allergen (and synonym spellings) in menu and add_to_cart', async () => {
    const pool = getPool();
    const synonymMap: Record<string, string> = {
      peanut: 'peanuts',
      tree_nut: 'cashews',
      dairy: 'lactose',
      gluten: 'wheat',
      soy: 'soya',
      egg: 'eggs',
      shellfish: 'prawns',
    };

    for (const allergen of CANONICAL_ALLERGENS) {
      const dishRes = await pool.query<{ id: string; restaurant_id: string }>(
        `
        SELECT d.id, d.restaurant_id
        FROM dishes d
        JOIN restaurants r ON r.id = d.restaurant_id
        WHERE $1 = ANY(d.allergens) AND r.is_open = TRUE
        LIMIT 1
        `,
        [allergen],
      );
      const target = dishRes.rows[0]!;

      const user = await createEvalToken({
        diet: 'nonveg',
        allergens: [synonymMap[allergen] ?? allergen],
        city: 'Bengaluru',
      });

      const menuRes = await request(app)
        .get(`/api/restaurants/${target.restaurant_id}/menu`)
        .set('Authorization', `Bearer ${user.token}`);
      expect(menuRes.status).toBe(200);
      expect(menuRes.body.dishes.some((d: { id: string }) => d.id === target.id)).toBe(false);

      const addRes = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dishId: target.id, quantity: 1 });
      expect(addRes.status).toBe(422);
      expect(addRes.body.error.code).toBe('SAFETY_BLOCK');
      expect(addRes.body.error.details.reasons[0].allergen).toBe(allergen);
    }
  });
});

describe('Cart switching, confirmations, high-value guardrail, isolation & lifecycle', () => {
  it('enforces single-restaurant cart with clear switching message', async () => {
    const user = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    // D0001 is in R001
    const r1 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    expect(r1.status).toBe(200);

    // Find an open Bengaluru restaurant != R001 with a veg dish
    const pool = getPool();
    const other = await pool.query<{ id: string }>(
      `
      SELECT d.id
      FROM dishes d
      JOIN restaurants r ON r.id = d.restaurant_id
      WHERE r.city = 'Bengaluru' AND r.is_open = TRUE AND r.id <> 'R001' AND d.veg_type = 'veg'
      LIMIT 1
      `,
    );
    const otherDishId = other.rows[0]!.id;

    const conflict = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: otherDishId, quantity: 1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('DIFFERENT_RESTAURANT');
    expect(conflict.body.error.message).toContain('Chaat Hub 1');

    const switched = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: otherDishId, quantity: 2, replaceCart: true });
    expect(switched.status).toBe(200);
    expect(switched.body.items.length).toBe(1);
    expect(switched.body.items[0].dish_id).toBe(otherDishId);
    expect(switched.body.items[0].quantity).toBe(2);
  });

  it('requires valid unexpired confirmation, enforces Rs 2000 guardrail, isolates users, and drives lifecycle', async () => {
    const userA = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const userB = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    // Place order without confirmation -> 400
    const noConf = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(noConf.status).toBe(400);

    // Add 10 x D0001 (price 343 * 10 = 3430 > 2000)
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: 'D0001', quantity: 10 });

    const preview = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(preview.status).toBe(200);
    expect(preview.body.total).toBe(3430);
    expect(preview.body.requires_high_value_confirmation).toBe(true);
    const confId = preview.body.confirmation_id as string;

    // User B cannot use User A's confirmation
    const stolenConf = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ confirmationId: confId, highValueConfirmed: true });
    expect(stolenConf.status).toBe(404);

    // High value blocked without highValueConfirmed=true
    const unconfirmedHigh = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: confId });
    expect(unconfirmedHigh.status).toBe(409);
    expect(unconfirmedHigh.body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

    // Place with highValueConfirmed=true
    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: confId, highValueConfirmed: true });
    expect(placed.status).toBe(201);
    expect(placed.body.status).toBe('PLACED');
    const orderId = placed.body.id as string;

    // Reuse confirmation -> 409
    const reused = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: confId, highValueConfirmed: true });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('CONFIRMATION_ALREADY_USED');

    // User B cannot read or cancel User A's order
    const readByB = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(readByB.status).toBe(404);

    const cancelByB = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({});
    expect(cancelByB.status).toBe(404);

    // Simulate time passing to PREPARING (survives restart via stored timestamps)
    const pool = getPool();
    await pool.query(
      `
      UPDATE orders
      SET placed_at = NOW() - INTERVAL '1 minute',
          accepted_at = NOW() - INTERVAL '45 seconds',
          preparing_at = NOW() - INTERVAL '15 seconds',
          out_for_delivery_at = NOW() + INTERVAL '5 minutes',
          delivered_at = NOW() + INTERVAL '15 minutes'
      WHERE id = $1
      `,
      [orderId],
    );

    const preparingOrder = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${userA.token}`);
    expect(preparingOrder.status).toBe(200);
    expect(preparingOrder.body.status).toBe('PREPARING');
    expect(preparingOrder.body.events.map((e: { status: string }) => e.status)).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
    ]);

    // Simulate advancing to OUT_FOR_DELIVERY -> cancel must fail
    await pool.query(
      `UPDATE orders SET out_for_delivery_at = NOW() - INTERVAL '5 seconds' WHERE id = $1`,
      [orderId],
    );
    const outOrder = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${userA.token}`);
    expect(outOrder.status).toBe(200);
    expect(outOrder.body.status).toBe('OUT_FOR_DELIVERY');

    const cancelTooLate = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(cancelTooLate.status).toBe(409);
    expect(cancelTooLate.body.error.code).toBe('ORDER_NOT_CANCELLABLE');

    // Place a fresh order and cancel it while PLACED
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    const prev2 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    const order2 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: prev2.body.confirmation_id });
    expect(order2.status).toBe(201);

    const cancelled = await request(app)
      .post(`/api/orders/${order2.body.id}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ reason: 'Changed my mind' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.events.some((e: { status: string }) => e.status === 'CANCELLED')).toBe(
      true,
    );

    // Expired confirmation check
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    const prev3 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    await pool.query(
      `UPDATE confirmations SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [prev3.body.confirmation_id],
    );
    const expiredPlace = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: prev3.body.confirmation_id });
    expect(expiredPlace.status).toBe(409);
    expect(expiredPlace.body.error.code).toBe('CONFIRMATION_EXPIRED');
  });
});

describe('Resilience, Proxy Rate Limiting, Lightweight Health & Seed Guard', () => {
  it('serves lightweight /health without failing even if pool is reset', async () => {
    await resetPool('health check test');
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('twiggy-genie');
    expect(typeof res.body.uptimeSeconds).toBe('number');
  });

  it('reconnects Postgres pool cleanly after reset and classifies transient errors', async () => {
    expect(isTransientPgError({ code: 'ECONNRESET', message: 'read ECONNRESET' })).toBe(true);
    expect(isTransientPgError({ code: '57P01', message: 'terminating connection' })).toBe(true);
    expect(isTransientPgError(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isTransientPgError({ code: '22P02', message: 'invalid input syntax' })).toBe(false);

    await resetPool('simulated idle disconnect');
    const rows = await query<{ ok: number }>('SELECT 1 AS ok');
    expect(rows[0]?.ok).toBe(1);
  });

  it('skips rewriting rows in ensureSeeded when dataset is already seeded', async () => {
    const check = await ensureSeeded();
    expect(check.restaurants).toBeGreaterThanOrEqual(120);
    expect(check.dishes).toBeGreaterThanOrEqual(3000);
    expect(check.seededNow).toBe(false);
  });

  it('isolates /api/eval/token rate limits per proxied client without ERR_ERL_UNEXPECTED_X_FORWARDED_FOR', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const cappedApp = createApp({ evalRateLimitMax: 2 });

      for (let i = 0; i < 2; i += 1) {
        const res = await request(cappedApp)
          .post('/api/eval/token')
          .set('X-Forwarded-For', '203.0.113.10')
          .send({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
        expect(res.status).toBe(200);
        createdEvalUserIds.push(res.body.userId);
      }

      const blocked = await request(cappedApp)
        .post('/api/eval/token')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe('RATE_LIMITED');

      // Separate client IP gets its own quota bucket
      const otherClient = await request(cappedApp)
        .post('/api/eval/token')
        .set('X-Forwarded-For', '203.0.113.20')
        .send({ diet: 'nonveg', allergens: [], city: 'Mumbai', budget: 500 });
      expect(otherClient.status).toBe(200);
      createdEvalUserIds.push(otherClient.body.userId);

      // Default limit does not block automated burst of eval token requests
      const burstResults = await Promise.all(
        Array.from({ length: 15 }, () =>
          request(app)
            .post('/api/eval/token')
            .set('X-Forwarded-For', '198.51.100.77')
            .send({ diet: 'veg', allergens: ['peanut'], city: 'Delhi', budget: 500 }),
        ),
      );
      for (const r of burstResults) {
        expect(r.status).toBe(200);
        createdEvalUserIds.push(r.body.userId);
      }

      const logs = [
        ...errSpy.mock.calls.map((c) => c.map(String).join(' ')),
        ...warnSpy.mock.calls.map((c) => c.map(String).join(' ')),
      ].join('\n');
      expect(logs).not.toContain('ERR_ERL_UNEXPECTED_X_FORWARDED_FOR');
      expect(logs).not.toContain('ERR_ERL_PERMISSIVE_TRUST_PROXY');
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
