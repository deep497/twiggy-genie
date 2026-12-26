import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CITY_CENTROIDS,
  SUPPORTED_CITIES,
  normalizeCityName,
  resolveCityCoordinates,
} from '../src/domain/cities.js';
import {
  ASSUMED_CITY_SPEED_KMH,
  computeDeliveryFee,
  computeEta,
  computeTravelMinutes,
  haversineKm,
} from '../src/domain/eta.js';
import {
  buildOrderSchedule,
  canCancelOrder,
  computeOrderStatus,
  computeReachedEvents,
} from '../src/domain/lifecycle.js';
import {
  CANONICAL_ALLERGENS,
  evaluateDishSafety,
  normalizeAllergen,
  normalizeAllergenList,
} from '../src/domain/safety.js';

describe('cities & centroids', () => {
  it('resolves all 6 cities and common aliases', () => {
    for (const city of SUPPORTED_CITIES) {
      const resolved = resolveCityCoordinates(city);
      expect(resolved.city).toBe(city);
      expect(resolved.lat).toBeCloseTo(CITY_CENTROIDS[city].lat, 5);
      expect(resolved.lng).toBeCloseTo(CITY_CENTROIDS[city].lng, 5);
    }
    expect(normalizeCityName('  bangalore ')).toBe('Bengaluru');
    expect(normalizeCityName('Bombay')).toBe('Mumbai');
    expect(normalizeCityName('New Delhi')).toBe('Delhi');
    expect(normalizeCityName('Madras')).toBe('Chennai');
    expect(() => resolveCityCoordinates('Atlantis')).toThrow();
  });

  it('matches the actual restaurant dataset centroids', () => {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), 'data/twiggy_genie_v1/restaurants.json'),
      'utf8',
    );
    const rests = JSON.parse(raw) as Array<{ city: string; lat: number; lng: number }>;
    for (const city of SUPPORTED_CITIES) {
      const list = rests.filter((r) => r.city === city);
      expect(list.length).toBe(20);
      const meanLat = list.reduce((s, r) => s + r.lat, 0) / list.length;
      const meanLng = list.reduce((s, r) => s + r.lng, 0) / list.length;
      expect(CITY_CENTROIDS[city].lat).toBeCloseTo(meanLat, 4);
      expect(CITY_CENTROIDS[city].lng).toBeCloseTo(meanLng, 4);
    }
  });
});

describe('ETA & Haversine', () => {
  it('computes zero distance and zero travel time for identical points', () => {
    expect(haversineKm(12.968, 77.587, 12.968, 77.587)).toBe(0);
    expect(computeTravelMinutes(0)).toBe(0);
  });

  it('computes realistic inter-city distance and intra-city ETA', () => {
    const blrToBom = haversineKm(
      CITY_CENTROIDS.Bengaluru.lat,
      CITY_CENTROIDS.Bengaluru.lng,
      CITY_CENTROIDS.Mumbai.lat,
      CITY_CENTROIDS.Mumbai.lng,
    );
    expect(blrToBom).toBeGreaterThan(800);
    expect(blrToBom).toBeLessThan(900);

    const eta = computeEta({
      prepMinutes: 15,
      restaurantLat: 13.04221,
      restaurantLng: 77.61355,
      userLat: CITY_CENTROIDS.Bengaluru.lat,
      userLng: CITY_CENTROIDS.Bengaluru.lng,
    });
    const expectedTravel = Math.max(
      1,
      Math.ceil((eta.distanceKm / ASSUMED_CITY_SPEED_KMH) * 60),
    );
    expect(eta.travelMinutes).toBe(expectedTravel);
    expect(eta.etaMinutes).toBe(15 + expectedTravel);
  });

  it('computes predictable delivery fees', () => {
    expect(computeDeliveryFee(0)).toBe(0);
    expect(computeDeliveryFee(250)).toBe(25);
    expect(computeDeliveryFee(300)).toBe(0);
  });
});

describe('Safety module (diet, allergens, synonyms, fail-closed)', () => {
  const vegJainDish = {
    id: 'D_JAIN',
    name: 'Idli Sambar',
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
  };
  const vegNonJainDish = {
    id: 'D_VEG',
    name: 'Mysore Masala Dosa',
    veg_type: 'veg',
    jain_friendly: false,
    allergens: [],
  };
  const eggDish = {
    id: 'D_EGG',
    name: 'Egg Biryani',
    veg_type: 'egg',
    jain_friendly: false,
    allergens: ['egg'],
  };
  const nonvegWithEggDish = {
    id: 'D_NONVEG_EGG',
    name: 'Chicken Kathi Roll',
    veg_type: 'nonveg',
    jain_friendly: false,
    allergens: ['gluten', 'egg'],
  };
  const nonvegDish = {
    id: 'D_NONVEG',
    name: 'Chettinad Chicken',
    veg_type: 'nonveg',
    jain_friendly: false,
    allergens: [],
  };

  it('fails closed when dish metadata or user diet is missing/invalid', () => {
    expect(
      evaluateDishSafety(
        { veg_type: undefined, jain_friendly: true, allergens: [] },
        { diet: 'veg', allergens: [] },
      ).safe,
    ).toBe(false);

    expect(
      evaluateDishSafety(
        { veg_type: 'veg', jain_friendly: true, allergens: null },
        { diet: 'veg', allergens: [] },
      ).safe,
    ).toBe(false);

    expect(
      evaluateDishSafety(
        { veg_type: 'veg', jain_friendly: undefined, allergens: [] },
        { diet: 'jain', allergens: [] },
      ).safe,
    ).toBe(false);

    const badDiet = evaluateDishSafety(vegJainDish, { diet: 'keto', allergens: [] });
    expect(badDiet.safe).toBe(false);
    expect(badDiet.reasons[0]?.code).toBe('UNPROVEN_USER_DIET');
  });

  it('enforces veg, jain, eggetarian, and nonveg diets accurately', () => {
    // jain
    expect(evaluateDishSafety(vegJainDish, { diet: 'jain', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(vegNonJainDish, { diet: 'jain', allergens: [] }).safe).toBe(false);
    expect(evaluateDishSafety(eggDish, { diet: 'jain', allergens: [] }).safe).toBe(false);
    expect(evaluateDishSafety(nonvegDish, { diet: 'jain', allergens: [] }).safe).toBe(false);

    // veg
    expect(evaluateDishSafety(vegJainDish, { diet: 'veg', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(vegNonJainDish, { diet: 'veg', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(eggDish, { diet: 'veg', allergens: [] }).safe).toBe(false);
    expect(evaluateDishSafety(nonvegDish, { diet: 'veg', allergens: [] }).safe).toBe(false);

    // eggetarian
    expect(evaluateDishSafety(vegJainDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(vegNonJainDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(
      true,
    );
    expect(evaluateDishSafety(eggDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(nonvegWithEggDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(
      false,
    );
    expect(evaluateDishSafety(nonvegDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(false);
    // eggetarian who ALSO has an egg allergy must be blocked from egg dishes
    expect(evaluateDishSafety(eggDish, { diet: 'eggetarian', allergens: ['egg'] }).safe).toBe(
      false,
    );

    // nonveg
    expect(evaluateDishSafety(vegJainDish, { diet: 'nonveg', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(eggDish, { diet: 'nonveg', allergens: [] }).safe).toBe(true);
    expect(evaluateDishSafety(nonvegDish, { diet: 'nonveg', allergens: [] }).safe).toBe(true);
  });

  it('normalizes allergen spellings and synonyms across all 7 dataset allergens', () => {
    const synonymPairs: Array<[string, string]> = [
      ['peanuts', 'peanut'],
      ['Groundnuts', 'peanut'],
      ['moongphali', 'peanut'],
      ['Tree Nuts', 'tree_nut'],
      ['cashews', 'tree_nut'],
      ['almonds', 'tree_nut'],
      ['kaju', 'tree_nut'],
      ['milk', 'dairy'],
      ['Lactose', 'dairy'],
      ['paneer', 'dairy'],
      ['ghee', 'dairy'],
      ['wheat', 'gluten'],
      ['maida', 'gluten'],
      ['soya', 'soy'],
      ['tofu', 'soy'],
      ['eggs', 'egg'],
      ['anda', 'egg'],
      ['prawns', 'shellfish'],
      ['shrimp', 'shellfish'],
      ['crab', 'shellfish'],
    ];
    for (const [input, expected] of synonymPairs) {
      expect(normalizeAllergen(input)).toBe(expected);
    }

    expect(
      normalizeAllergenList(['Peanuts', 'groundnut', 'LACTOSE', 'prawns']),
    ).toEqual(['peanut', 'dairy', 'shellfish']);

    for (const allergen of CANONICAL_ALLERGENS) {
      const res = evaluateDishSafety(
        { veg_type: 'veg', jain_friendly: true, allergens: [allergen] },
        { diet: 'nonveg', allergens: [allergen] },
      );
      expect(res.safe).toBe(false);
      expect(res.reasons[0]?.code).toBe('ALLERGEN_CONFLICT');
      expect(res.reasons[0]?.allergen).toBe(allergen);
    }
  });
});

describe('Order lifecycle (timestamp-driven)', () => {
  it('computes PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED deterministically', () => {
    const t0 = new Date('2026-12-26T10:00:00.000Z');
    const schedule = buildOrderSchedule(t0, 15, 25);
    const milestones = { ...schedule, cancelled_at: null };

    expect(computeOrderStatus(milestones, new Date('2026-12-26T10:00:05.000Z'))).toBe('PLACED');
    expect(computeOrderStatus(milestones, new Date(schedule.accepted_at.getTime()))).toBe(
      'ACCEPTED',
    );
    expect(computeOrderStatus(milestones, new Date(schedule.preparing_at.getTime()))).toBe(
      'PREPARING',
    );
    expect(computeOrderStatus(milestones, new Date(schedule.out_for_delivery_at.getTime()))).toBe(
      'OUT_FOR_DELIVERY',
    );
    expect(computeOrderStatus(milestones, new Date(schedule.delivered_at.getTime()))).toBe(
      'DELIVERED',
    );

    expect(canCancelOrder(milestones, new Date(schedule.preparing_at.getTime())).allowed).toBe(
      true,
    );
    expect(
      canCancelOrder(milestones, new Date(schedule.out_for_delivery_at.getTime())).allowed,
    ).toBe(false);
    expect(canCancelOrder(milestones, new Date(schedule.delivered_at.getTime())).allowed).toBe(
      false,
    );

    const events = computeReachedEvents(
      milestones,
      null,
      new Date(schedule.preparing_at.getTime()),
    );
    expect(events.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING']);
  });
});
