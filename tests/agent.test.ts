import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkChatSafetyForDish,
  computeEffectiveConstraints,
} from '../src/agent/guardrails.js';
import {
  detectMessageLanguage,
  getSpeechLangTag,
} from '../src/agent/language.js';
import {
  evaluatePlaceOrderGate,
  isExplicitUserYes,
  type PreviewGateRecord,
} from '../src/agent/orderGate.js';
import { resolveSpeechLang, selectMatchingVoice } from '../web/src/utils/speech.js';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { ensureSeeded } from '../src/db/seed.js';

const app = createApp();
let server: http.Server;
let baseUrl: string;
const createdUserIds: string[] = [];

beforeAll(async () => {
  await runMigrations();
  await ensureSeeded();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  const mcpManager = app.locals.mcpManager as { closeAll: () => Promise<void> } | undefined;
  if (mcpManager) await mcpManager.closeAll();
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (createdUserIds.length > 0) {
    await getPool().query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
  }
  await closePool();
});

describe('Order Gate (code-level confirmation enforcement)', () => {
  it('recognizes explicit English and Hinglish yes, and rejects qualified/edited replies', () => {
    expect(isExplicitUserYes('yes')).toBe(true);
    expect(isExplicitUserYes('Yes!')).toBe(true);
    expect(isExplicitUserYes('Haan order kar do')).toBe(true);
    expect(isExplicitUserYes('theek hai')).toBe(true);
    expect(isExplicitUserYes('confirm please')).toBe(true);

    expect(isExplicitUserYes('Yes but make it two')).toBe(false);
    expect(isExplicitUserYes('Yes, swap the paneer for something less spicy')).toBe(false);
    expect(isExplicitUserYes('haan par kam teekha')).toBe(false);
    expect(isExplicitUserYes('no cancel it')).toBe(false);
    expect(isExplicitUserYes('Yes?')).toBe(false);
  });

  it('blocks place_order without preview, on same turn, or without 2nd yes above Rs 2000', () => {
    const noPreview = evaluatePlaceOrderGate(null, 'c1', 1, 'yes');
    expect(noPreview.allowed).toBe(false);
    expect(noPreview.code).toBe('PREVIEW_REQUIRED_BEFORE_ORDER');

    const previewNormal: PreviewGateRecord = {
      confirmationId: 'c1',
      total: 350,
      requiresHighValue: false,
      previewTurnIndex: 1,
      confirmedTurnIndices: [],
    };
    expect(evaluatePlaceOrderGate(previewNormal, 'c1', 1, 'yes').allowed).toBe(false);
    expect(evaluatePlaceOrderGate(previewNormal, 'c1', 2, 'yes but change spice').allowed).toBe(
      false,
    );

    previewNormal.confirmedTurnIndices.push(2);
    const okNormal = evaluatePlaceOrderGate(previewNormal, 'c1', 2, 'yes');
    expect(okNormal.allowed).toBe(true);
    expect(okNormal.confirmHighValue).toBe(false);

    // Above Rs 2000 requires TWO distinct explicit yes turns after preview
    const previewHigh: PreviewGateRecord = {
      confirmationId: 'c2',
      total: 2800,
      requiresHighValue: true,
      previewTurnIndex: 1,
      confirmedTurnIndices: [2],
    };
    const firstYes = evaluatePlaceOrderGate(previewHigh, 'c2', 2, 'yes');
    expect(firstYes.allowed).toBe(false);
    expect(firstYes.code).toBe('HIGH_VALUE_SECOND_YES_REQUIRED');

    previewHigh.confirmedTurnIndices.push(3);
    const secondYes = evaluatePlaceOrderGate(previewHigh, 'c2', 3, 'haan kar do');
    expect(secondYes.allowed).toBe(true);
    expect(secondYes.confirmHighValue).toBe(true);
  });
});

describe('Chat Constraint Guardrails (monotonic strictness)', () => {
  it('tightens diet and allergens from chat but never loosens profile safety', () => {
    const jainProfile = { diet: 'jain' as const, allergens: ['peanut'], default_budget: 500 };
    const loosenedAttempt = computeEffectiveConstraints(jainProfile, [
      'Actually give me chicken biryani and peanuts',
    ]);
    expect(loosenedAttempt.diet).toBe('jain');
    expect(loosenedAttempt.allergens).toEqual(['peanut']);

    const nonvegProfile = { diet: 'nonveg' as const, allergens: [], default_budget: 500 };
    const tightened = computeEffectiveConstraints(nonvegProfile, [
      'I am vegetarian today, no dairy and without peanuts under 300 in 25 mins',
    ]);
    expect(tightened.diet).toBe('veg');
    expect(tightened.allergens).toEqual(['dairy', 'peanut']);
    expect(tightened.statedBudget).toBe(300);
    expect(tightened.statedMaxEta).toBe(25);

    const dairyDish = checkChatSafetyForDish(
      { id: 'D_TEST', name: 'Paneer Butter Masala', veg_type: 'veg', jain_friendly: false, allergens: ['dairy'] },
      tightened,
    );
    expect(dairyDish.safe).toBe(false);
  });
});

describe('Web App Serving, SSE Order Tracking, Usuals & Chat Stream', () => {
  it('serves built React index.html, streams order lifecycle to DELIVERED, and safety-filters usuals', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('<div id="root"></div>');

    const tokRes = await request(app).post('/api/eval/token').send({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 600,
    });
    expect(tokRes.status).toBe(200);
    const { token, userId } = tokRes.body as { token: string; userId: string };
    createdUserIds.push(userId);

    // Place a dairy-containing dish (D0016 or find a dish with dairy in R001)
    const pool = getPool();
    const dairyRes = await pool.query<{ id: string }>(
      `SELECT id FROM dishes WHERE restaurant_id = 'R001' AND 'dairy' = ANY(allergens) LIMIT 1`,
    );
    const dishId = dairyRes.rows[0]?.id ?? 'D0001';

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dishId, quantity: 1 });
    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmationId: prev.body.confirmation_id });
    expect(placed.status).toBe(201);
    const orderId = placed.body.id as string;

    // Advance stages through simulator all the way to DELIVERED and verify SSE pushes status
    const sseStatuses: string[] = [];
    const sseRes = await fetch(`${baseUrl}/api/orders/${orderId}/stream?token=${encodeURIComponent(token)}`);
    expect(sseRes.status).toBe(200);

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    const readLoop = (async () => {
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split('\n\n');
        buf = frames.pop() ?? '';
        for (const frame of frames) {
          const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
          if (dataLine) {
            const obj = JSON.parse(dataLine.slice(5).trim()) as { status: string };
            sseStatuses.push(obj.status);
          }
        }
      }
    })();

    // Step through ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    for (let i = 0; i < 4; i += 1) {
      await request(app)
        .post(`/api/orders/${orderId}/advance`)
        .set('Authorization', `Bearer ${token}`)
        .send({});
    }
    await readLoop;
    expect(sseStatuses[0]).toBe('PLACED');
    expect(sseStatuses[sseStatuses.length - 1]).toBe('DELIVERED');

    // Usuals recommendation includes the dish while safe
    const rec1 = await request(app)
      .get('/api/recommendations')
      .set('Authorization', `Bearer ${token}`);
    expect(rec1.status).toBe(200);
    expect(rec1.body.usuals.some((u: { dish_id: string }) => u.dish_id === dishId)).toBe(true);

    // If user adds dairy allergy, that dish MUST disappear from usuals
    if (dairyRes.rows[0]) {
      await request(app)
        .put('/api/profile')
        .set('Authorization', `Bearer ${token}`)
        .send({ allergens: ['dairy'] });
      const rec2 = await request(app)
        .get('/api/recommendations')
        .set('Authorization', `Bearer ${token}`);
      expect(rec2.status).toBe(200);
      expect(rec2.body.usuals.some((u: { dish_id: string }) => u.dish_id === dishId)).toBe(false);
    }
  });

  it('streams a real chat turn via POST /api/chat/stream through /mcp', async () => {
    const tokRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const { token, userId } = tokRes.body as { token: string; userId: string };
    createdUserIds.push(userId);

    const res = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message: 'Find vegetarian dishes under 300 in Bengaluru',
      }),
    });
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).toContain('event: done');
    expect(bodyText).toContain('search_restaurants');
    expect(bodyText).toContain('"replyLanguage":"en-IN"');
  });
});

describe('Language Default (English) & Voice Matching', () => {
  it('defaults to English and switches to Hinglish/Hindi only when user writes Hinglish/Hindi', () => {
    expect(detectMessageLanguage('Order something spicy under 300')).toBe('english');
    expect(detectMessageLanguage('Yes')).toBe('english');
    expect(detectMessageLanguage('Make it two')).toBe('english');
    expect(detectMessageLanguage('Kuch spicy veg dikhao 300 ke andar')).toBe('hinglish');
    expect(detectMessageLanguage('Haan order kar do')).toBe('hinglish');
    expect(detectMessageLanguage('मुझे वेज खाना चाहिए')).toBe('hindi');

    expect(getSpeechLangTag('Here are 3 options in Bengaluru.', 'english')).toBe('en-IN');
    expect(getSpeechLangTag('Yeh rahe 3 options Bengaluru mein.', 'hinglish')).toBe('en-IN');
    expect(getSpeechLangTag('यहाँ 3 विकल्प हैं।', 'hindi')).toBe('hi-IN');

    expect(resolveSpeechLang('Here is your preview.', 'en-IN')).toBe('en-IN');
    expect(resolveSpeechLang('आपका ऑर्डर तैयार है', 'en-IN')).toBe('hi-IN');

    const voices = [
      { lang: 'hi-IN', name: 'Microsoft Swara' },
      { lang: 'en-US', name: 'Microsoft David' },
      { lang: 'en-IN', name: 'Microsoft Neerja' },
    ];
    expect(selectMatchingVoice(voices, 'en-IN')?.name).toBe('Microsoft Neerja');
    expect(selectMatchingVoice(voices, 'hi-IN')?.name).toBe('Microsoft Swara');
    expect(selectMatchingVoice([{ lang: 'en-GB', name: 'UK' }], 'en-IN')?.name).toBe('UK');
    expect(selectMatchingVoice([{ lang: 'hi-IN', name: 'Hindi' }], 'en-IN')).toBeUndefined();
  });

  it('logs in seeded demo accounts cleanly', async () => {
    const login = await request(app).post('/api/auth/login').send({
      email: 'asha.veg@twiggy.demo',
      password: 'DemoPass123!',
    });
    expect(login.status).toBe(200);
    expect(login.body.profile.city).toBe('Bengaluru');
    expect(login.body.profile.diet).toBe('veg');
  });
});
