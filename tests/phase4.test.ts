import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeEffectiveConstraints } from '../src/agent/guardrails.js';
import { isExplicitUserYes } from '../src/agent/orderGate.js';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { ensureSeeded } from '../src/db/seed.js';
import { getTimeAndWeatherSuggestion } from '../src/domain/weather.js';

const app = createApp();
const createdUserIds: string[] = [];

async function makeEvalUser(profile: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget?: number;
}) {
  const res = await request(app).post('/api/eval/token').send(profile);
  expect(res.status).toBe(200);
  createdUserIds.push(res.body.userId);
  return { token: res.body.token as string, userId: res.body.userId as string };
}

beforeAll(async () => {
  await runMigrations();
  await ensureSeeded();
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await getPool().query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
  }
  await closePool();
});

describe('Phase 4: /health, Weather Suggestions & Hinglish', () => {
  it('serves GET /health for Render health checks', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('parses Hinglish budget, ETA, allergen, and confirmation phrases', () => {
    const constraints = computeEffectiveConstraints(
      { diet: 'nonveg', allergens: [], default_budget: 500 },
      ['300 ke andar 25 min mein kuch veg bina peanut chahiye'],
    );
    expect(constraints.statedBudget).toBe(300);
    expect(constraints.statedMaxEta).toBe(25);
    expect(constraints.allergens).toContain('peanut');

    expect(isExplicitUserYes('haan order kar do')).toBe(true);
    expect(isExplicitUserYes('bilkul theek hai')).toBe(true);
    expect(isExplicitUserYes('haan par kam teekha')).toBe(false);
  });

  it('produces time-of-day and weather suggestions (Open-Meteo or graceful fallback)', async () => {
    const suggestion = await getTimeAndWeatherSuggestion({
      city: 'Bengaluru',
      lat: 12.968,
      lng: 77.587,
      budget: 500,
    });
    expect(suggestion.city).toBe('Bengaluru');
    expect(['Breakfast', 'Lunch', 'Evening Snacks', 'Dinner']).toContain(
      suggestion.meal_period,
    );
    expect(['open-meteo', 'fallback']).toContain(suggestion.source);
    expect(suggestion.suggestion_text.length).toBeGreaterThan(10);
  });
});

describe('Phase 4: Group Orders (per-owner safety, group allergen conflicts, host-only checkout)', () => {
  it('enforces per-owner dish safety, warns on cross-group allergen conflicts, and restricts checkout to host', async () => {
    const host = await makeEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const otherUser = await makeEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const pool = getPool();

    // Closed restaurant cannot host a group order
    const closedGroup = await request(app)
      .post('/api/group-orders')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ restaurantId: 'R013' });
    expect(closedGroup.status).toBe(409);

    // Find an open restaurant with both a safe veg dish (no peanut) and a peanut-containing dish
    const dishPair = await pool.query<{
      restaurant_id: string;
      safe_veg_id: string;
      peanut_dish_id: string;
    }>(`
      SELECT
        r.id AS restaurant_id,
        (SELECT d1.id FROM dishes d1 WHERE d1.restaurant_id = r.id AND d1.veg_type = 'veg' AND NOT ('peanut' = ANY(d1.allergens)) LIMIT 1) AS safe_veg_id,
        (SELECT d2.id FROM dishes d2 WHERE d2.restaurant_id = r.id AND 'peanut' = ANY(d2.allergens) LIMIT 1) AS peanut_dish_id
      FROM restaurants r
      WHERE r.city = 'Bengaluru' AND r.is_open = TRUE
        AND EXISTS (SELECT 1 FROM dishes d1 WHERE d1.restaurant_id = r.id AND d1.veg_type = 'veg' AND NOT ('peanut' = ANY(d1.allergens)))
        AND EXISTS (SELECT 1 FROM dishes d2 WHERE d2.restaurant_id = r.id AND 'peanut' = ANY(d2.allergens))
      LIMIT 1
    `);
    const target = dishPair.rows[0]!;

    const created = await request(app)
      .post('/api/group-orders')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ restaurantId: target.restaurant_id });
    expect(created.status).toBe(201);
    const shareCode = created.body.share_code as string;
    expect(created.body.is_host).toBe(true);

    // Friend A (veg + peanut allergy) tries adding peanut dish -> 422 SAFETY_BLOCK
    const blockedFriendA = await request(app)
      .post(`/api/group-orders/${shareCode}/items`)
      .send({
        participantName: 'Asha',
        diet: 'veg',
        allergens: ['peanut'],
        dishId: target.peanut_dish_id,
        quantity: 1,
      });
    expect(blockedFriendA.status).toBe(422);
    expect(blockedFriendA.body.error.code).toBe('SAFETY_BLOCK');

    // Friend A adds safe veg dish -> 200
    const addA = await request(app)
      .post(`/api/group-orders/${shareCode}/items`)
      .send({
        participantName: 'Asha',
        diet: 'veg',
        allergens: ['peanut'],
        dishId: target.safe_veg_id,
        quantity: 1,
      });
    expect(addA.status).toBe(200);
    expect(addA.body.allergen_conflicts.length).toBe(0);

    // Friend B (nonveg, no allergies) adds peanut dish -> 200, AND triggers cross-group allergen conflict warning for Asha!
    const addB = await request(app)
      .post(`/api/group-orders/${shareCode}/items`)
      .send({
        participantName: 'Rohan',
        diet: 'nonveg',
        allergens: [],
        dishId: target.peanut_dish_id,
        quantity: 1,
      });
    expect(addB.status).toBe(200);
    expect(addB.body.allergen_conflicts.length).toBeGreaterThan(0);
    expect(addB.body.allergen_conflicts[0].allergen).toBe('peanut');
    expect(addB.body.allergen_conflicts[0].affected_participants).toContain('Asha');

    // Non-host cannot preview or place
    const nonHostPrev = await request(app)
      .post(`/api/group-orders/${shareCode}/preview`)
      .set('Authorization', `Bearer ${otherUser.token}`)
      .send({});
    expect(nonHostPrev.status).toBe(403);

    // Host previews & places
    const hostPrev = await request(app)
      .post(`/api/group-orders/${shareCode}/preview`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({});
    expect(hostPrev.status).toBe(200);
    expect(hostPrev.body.warnings.some((w: string) => w.includes('peanut'))).toBe(true);

    const hostPlace = await request(app)
      .post(`/api/group-orders/${shareCode}/place`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        confirmationId: hostPrev.body.confirmation_id,
        highValueConfirmed: hostPrev.body.requires_extra_confirmation,
      });
    expect(hostPlace.status).toBe(201);
    expect(hostPlace.body.status).toBe('PLACED');
  });
});
