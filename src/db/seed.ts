import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, withTransaction } from './pool.js';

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
  });

  return { restaurants: restaurants.length, dishes: dishes.length };
}

export async function ensureSeeded(): Promise<{ restaurants: number; dishes: number }> {
  const pool = getPool();
  const [rRes, dRes] = await Promise.all([
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM restaurants'),
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM dishes'),
  ]);
  const rCount = Number(rRes.rows[0]?.cnt ?? 0);
  const dCount = Number(dRes.rows[0]?.cnt ?? 0);
  if (rCount >= 120 && dCount >= 3000) {
    return { restaurants: rCount, dishes: dCount };
  }
  return seedDatabase();
}
