import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../domain/auth.js';
import { resolveCityCoordinates } from '../domain/cities.js';
import type { Diet } from '../domain/safety.js';
import { getPool, withTransaction } from './pool.js';

export const DEMO_ACCOUNTS: ReadonlyArray<{
  email: string;
  password: string;
  name: string;
  city: string;
  address: string;
  diet: Diet;
  allergens: string[];
  budget: number;
}> = [
  {
    email: 'asha.veg@twiggy.demo',
    password: 'DemoPass123!',
    name: 'Asha (Demo Veg)',
    city: 'Bengaluru',
    address: 'Indiranagar 100ft Road, Bengaluru',
    diet: 'veg',
    allergens: ['peanut'],
    budget: 500,
  },
  {
    email: 'rohan.nonveg@twiggy.demo',
    password: 'DemoPass123!',
    name: 'Rohan (Demo Non-Veg)',
    city: 'Mumbai',
    address: 'Bandra West, Mumbai',
    diet: 'nonveg',
    allergens: [],
    budget: 800,
  },
  {
    email: 'meera.jain@twiggy.demo',
    password: 'DemoPass123!',
    name: 'Meera (Demo Jain)',
    city: 'Delhi',
    address: 'Connaught Place, New Delhi',
    diet: 'jain',
    allergens: ['dairy'],
    budget: 600,
  },
];

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../../data/twiggy_genie_v1');

export async function loadDataset(): Promise<{
  restaurants: RawRestaurant[];
  dishes: RawDish[];
}> {
  const [restaurantsRaw, dishesRaw] = await Promise.all([
    fs.readFile(path.join(DATA_DIR, 'restaurants.json'), 'utf8'),
    fs.readFile(path.join(DATA_DIR, 'dishes.json'), 'utf8'),
  ]);

  return {
    restaurants: JSON.parse(restaurantsRaw) as RawRestaurant[],
    dishes: JSON.parse(dishesRaw) as RawDish[],
  };
}

async function seedDemoAccounts(client: import('pg').PoolClient): Promise<void> {
  for (const demo of DEMO_ACCOUNTS) {
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`,
      [demo.email],
    );
    if (existing.rowCount === 0) {
      const coords = resolveCityCoordinates(demo.city);
      const passwordHash = await hashPassword(demo.password);
      const userInsert = await client.query<{ id: string }>(
        `
        INSERT INTO users (email, password_hash, name, is_eval)
        VALUES ($1, $2, $3, FALSE)
        RETURNING id
        `,
        [demo.email, passwordHash, demo.name],
      );
      const userId = userInsert.rows[0]!.id;
      await client.query(
        `
        INSERT INTO profiles (user_id, city, address, lat, lng, diet, allergens, default_budget)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `,
        [
          userId,
          coords.city,
          demo.address,
          coords.lat,
          coords.lng,
          demo.diet,
          demo.allergens,
          demo.budget,
        ],
      );
    }
  }
}

export async function seedDatabase(): Promise<{ restaurants: number; dishes: number }> {
  const { restaurants, dishes } = await loadDataset();

  await withTransaction(async (client) => {
    const restCols = 11;
    const restValues: unknown[] = [];
    const restPlaceholders = restaurants.map((r, idx) => {
      const base = idx * restCols;
      restValues.push(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open,
        r.price_band,
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`;
    });

    await client.query(
      `
      INSERT INTO restaurants (
        id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
      )
      VALUES ${restPlaceholders.join(',\n')}
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        city = EXCLUDED.city,
        cuisine = EXCLUDED.cuisine,
        description = EXCLUDED.description,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        rating = EXCLUDED.rating,
        open_hours = EXCLUDED.open_hours,
        is_open = EXCLUDED.is_open,
        price_band = EXCLUDED.price_band
      `,
      restValues,
    );

    const chunkSize = 500;
    const dishCols = 10;
    for (let i = 0; i < dishes.length; i += chunkSize) {
      const chunk = dishes.slice(i, i + chunkSize);
      const dishValues: unknown[] = [];
      const dishPlaceholders = chunk.map((d, idx) => {
        const base = idx * dishCols;
        dishValues.push(
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly,
          d.spice_level,
          d.allergens,
          d.price,
          d.prep_minutes,
          d.rating,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10})`;
      });

      await client.query(
        `
        INSERT INTO dishes (
          id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
        )
        VALUES ${dishPlaceholders.join(',\n')}
        ON CONFLICT (id) DO UPDATE SET
          restaurant_id = EXCLUDED.restaurant_id,
          name = EXCLUDED.name,
          veg_type = EXCLUDED.veg_type,
          jain_friendly = EXCLUDED.jain_friendly,
          spice_level = EXCLUDED.spice_level,
          allergens = EXCLUDED.allergens,
          price = EXCLUDED.price,
          prep_minutes = EXCLUDED.prep_minutes,
          rating = EXCLUDED.rating
        `,
        dishValues,
      );
    }

    await seedDemoAccounts(client);
  });

  return { restaurants: restaurants.length, dishes: dishes.length };
}

export async function ensureSeeded(): Promise<{
  restaurants: number;
  dishes: number;
  seededNow: boolean;
}> {
  const pool = getPool();
  const [rRes, dRes, uRes] = await Promise.all([
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM restaurants'),
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM dishes'),
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM users WHERE email = ANY($1::text[])', [
      DEMO_ACCOUNTS.map((d) => d.email),
    ]),
  ]);
  const rCount = Number(rRes.rows[0]?.cnt ?? 0);
  const dCount = Number(dRes.rows[0]?.cnt ?? 0);
  const demoCount = Number(uRes.rows[0]?.cnt ?? 0);

  if (rCount >= 120 && dCount >= 3000) {
    if (demoCount < DEMO_ACCOUNTS.length) {
      await withTransaction(async (client) => {
        await seedDemoAccounts(client);
      });
    }
    return { restaurants: rCount, dishes: dCount, seededNow: false };
  }

  const seeded = await seedDatabase();
  return { ...seeded, seededNow: true };
}
