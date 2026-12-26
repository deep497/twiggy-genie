import { getPool, withTransaction } from '../db/pool.js';
import { getUserWithProfile, type ProfileRecord } from './auth.js';
import { normalizeCityName } from './cities.js';
import { AppError } from './errors.js';
import { computeDeliveryFee, computeEta } from './eta.js';
import {
  buildOrderSchedule,
  canCancelOrder,
  computeOrderStatus,
  computeReachedEvents,
  type OrderMilestones,
  type OrderStatus,
  type OrderTimelineEvent,
} from './lifecycle.js';
import { evaluateDishSafety, type SafetyBlockReason } from './safety.js';

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const CONFIRMATION_TTL_MINUTES = 5;

interface RestaurantRow {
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

interface DishRow {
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

export interface SearchRestaurantsFilters {
  city?: string;
  query?: string;
  cuisine?: string;
  vegOnly?: boolean;
  maxPrice?: number;
  priceBand?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  isOpen?: boolean;
  includeClosed?: boolean;
  limit?: number;
}

export interface RestaurantSearchResult {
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
  distance_km: number;
  travel_minutes: number;
  min_eta_minutes: number | null;
  min_safe_price: number | null;
  safe_dish_count: number;
  matching_dishes: Array<{
    id: string;
    name: string;
    price: number;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    eta_minutes: number;
    rating: number;
  }>;
}

export async function searchRestaurants(
  userId: string,
  filters: SearchRestaurantsFilters = {},
): Promise<{
  city: string;
  total: number;
  restaurants: RestaurantSearchResult[];
}> {
  const { profile } = await getUserWithProfile(userId);
  const pool = getPool();

  let targetCity = profile.city;
  if (filters.city !== undefined && filters.city.trim() !== '') {
    const normalized = normalizeCityName(filters.city);
    if (!normalized) {
      throw new AppError(400, 'INVALID_CITY', `Unsupported city "${filters.city}".`);
    }
    targetCity = normalized;
  }

  const conditions: string[] = ['city = $1'];
  const params: unknown[] = [targetCity];

  if (filters.isOpen !== undefined) {
    params.push(filters.isOpen);
    conditions.push(`is_open = $${params.length}`);
  } else if (!filters.includeClosed) {
    conditions.push('is_open = TRUE');
  }

  if (filters.cuisine !== undefined && filters.cuisine.trim() !== '') {
    params.push(filters.cuisine.trim().toLowerCase());
    conditions.push(`LOWER(cuisine) = $${params.length}`);
  }

  if (filters.minRating !== undefined) {
    params.push(filters.minRating);
    conditions.push(`rating >= $${params.length}`);
  }

  if (filters.priceBand !== undefined) {
    params.push(filters.priceBand);
    conditions.push(`price_band = $${params.length}`);
  }

  const restRes = await pool.query<RestaurantRow>(
    `SELECT * FROM restaurants WHERE ${conditions.join(' AND ')} ORDER BY rating DESC, id ASC`,
    params,
  );
  const restaurants = restRes.rows;

  if (restaurants.length === 0) {
    return { city: targetCity, total: 0, restaurants: [] };
  }

  const restIds = restaurants.map((r) => r.id);
  const dishRes = await pool.query<DishRow>(
    `SELECT * FROM dishes WHERE restaurant_id = ANY($1::text[]) ORDER BY rating DESC, price ASC, id ASC`,
    [restIds],
  );

  const dishesByRest = new Map<string, DishRow[]>();
  for (const d of dishRes.rows) {
    const arr = dishesByRest.get(d.restaurant_id);
    if (arr) arr.push(d);
    else dishesByRest.set(d.restaurant_id, [d]);
  }

  const queryTerm = filters.query?.trim().toLowerCase() ?? '';
  const queryTokens = queryTerm
    ? queryTerm
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !['for', 'the', 'and', 'with', 'under', 'less', 'than'].includes(t))
    : [];
  const results: Array<{ item: RestaurantSearchResult; score: number }> = [];

  for (const rest of restaurants) {
    const allDishes = dishesByRest.get(rest.id) ?? [];
    const safeDishes = allDishes.filter((d) => evaluateDishSafety(d, profile).safe);

    const baseEta = computeEta({
      prepMinutes: 0,
      restaurantLat: rest.lat,
      restaurantLng: rest.lng,
      userLat: profile.lat,
      userLng: profile.lng,
    });

    const restText = `${rest.name} ${rest.cuisine}`.toLowerCase();
    const restPhraseMatches = !queryTerm || restText.includes(queryTerm);

    const candidates = safeDishes
      .map((d) => {
        const eta = computeEta({
          prepMinutes: d.prep_minutes,
          restaurantLat: rest.lat,
          restaurantLng: rest.lng,
          userLat: profile.lat,
          userLng: profile.lng,
        });
        return { dish: d, etaMinutes: eta.etaMinutes };
      })
      .filter(({ dish, etaMinutes }) => {
        if (filters.vegOnly && dish.veg_type !== 'veg') return false;
        if (filters.maxPrice !== undefined && dish.price > filters.maxPrice) return false;
        if (filters.maxEtaMinutes !== undefined && etaMinutes > filters.maxEtaMinutes) return false;
        if (filters.minSpiceLevel !== undefined && dish.spice_level < filters.minSpiceLevel) return false;
        if (filters.maxSpiceLevel !== undefined && dish.spice_level > filters.maxSpiceLevel) return false;
        return true;
      });

    if (candidates.length === 0) continue;

    let scoredMatches = candidates.map((c) => {
      if (!queryTerm) return { ...c, matchScore: 1 };
      const combined = `${restText} ${c.dish.name.toLowerCase()}`;
      if (restPhraseMatches || c.dish.name.toLowerCase().includes(queryTerm)) {
        return { ...c, matchScore: 10 };
      }
      if (queryTokens.length > 0) {
        const hits = queryTokens.filter((tok) => combined.includes(tok)).length;
        return { ...c, matchScore: hits };
      }
      return { ...c, matchScore: 0 };
    });

    // Prefer exact or full-token matches; only fall back to partial token hits when query has 2+ words
    const strong = scoredMatches.filter((m) => m.matchScore >= (queryTokens.length > 1 ? queryTokens.length : 1));
    if (strong.length > 0) {
      scoredMatches = strong;
    } else if (queryTokens.length > 1) {
      scoredMatches = scoredMatches.filter((m) => m.matchScore > 0);
    } else {
      scoredMatches = [];
    }

    if (scoredMatches.length === 0) {
      continue;
    }

    scoredMatches.sort((a, b) => b.matchScore - a.matchScore || b.dish.rating - a.dish.rating);
    const minEta = Math.min(...scoredMatches.map((m) => m.etaMinutes));
    const minPrice = Math.min(...scoredMatches.map((m) => m.dish.price));
    const bestScore = scoredMatches[0]!.matchScore;

    results.push({
      score: bestScore,
      item: {
        id: rest.id,
        name: rest.name,
        city: rest.city,
        cuisine: rest.cuisine,
        description: rest.description,
        lat: rest.lat,
        lng: rest.lng,
        rating: rest.rating,
        open_hours: rest.open_hours,
        is_open: rest.is_open,
        price_band: rest.price_band,
        distance_km: baseEta.distanceKm,
        travel_minutes: baseEta.travelMinutes,
        min_eta_minutes: minEta,
        min_safe_price: minPrice,
        safe_dish_count: safeDishes.length,
        matching_dishes: scoredMatches.slice(0, 5).map(({ dish, etaMinutes }) => ({
          id: dish.id,
          name: dish.name,
          price: dish.price,
          veg_type: dish.veg_type,
          jain_friendly: dish.jain_friendly,
          spice_level: dish.spice_level,
          eta_minutes: etaMinutes,
          rating: dish.rating,
        })),
      },
    });
  }

  results.sort((a, b) => b.score - a.score || b.item.rating - a.item.rating);
  const limit = filters.limit ?? 20;
  return {
    city: targetCity,
    total: results.length,
    restaurants: results.slice(0, limit).map((r) => r.item),
  };
}

export interface MenuFilters {
  query?: string;
  vegOnly?: boolean;
  maxPrice?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  includeUnsafe?: boolean;
}

export interface MenuDishItem extends DishRow {
  eta_minutes: number;
  travel_minutes: number;
  distance_km: number;
  safe: boolean;
  safety_reasons: SafetyBlockReason[];
}

export async function getRestaurantMenu(
  userId: string,
  restaurantId: string,
  filters: MenuFilters = {},
): Promise<{
  restaurant: RestaurantRow & { distance_km: number; travel_minutes: number };
  total_dishes: number;
  safe_dishes_count: number;
  blocked_dishes_count: number;
  dishes: MenuDishItem[];
}> {
  const { profile } = await getUserWithProfile(userId);
  const pool = getPool();

  const restRes = await pool.query<RestaurantRow>(
    `SELECT * FROM restaurants WHERE id = $1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', `Restaurant "${restaurantId}" not found.`);
  }

  const dishRes = await pool.query<DishRow>(
    `SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY rating DESC, price ASC, id ASC`,
    [restaurantId],
  );

  const baseEta = computeEta({
    prepMinutes: 0,
    restaurantLat: rest.lat,
    restaurantLng: rest.lng,
    userLat: profile.lat,
    userLng: profile.lng,
  });

  const queryTerm = filters.query?.trim().toLowerCase() ?? '';
  let blockedCount = 0;
  let safeCount = 0;
  const items: MenuDishItem[] = [];

  for (const dish of dishRes.rows) {
    const safety = evaluateDishSafety(dish, profile);
    if (safety.safe) safeCount += 1;
    else blockedCount += 1;

    if (!filters.includeUnsafe && !safety.safe) {
      continue;
    }

    if (filters.vegOnly && dish.veg_type !== 'veg') continue;
    if (filters.maxPrice !== undefined && dish.price > filters.maxPrice) continue;
    if (filters.minSpiceLevel !== undefined && dish.spice_level < filters.minSpiceLevel) continue;
    if (filters.maxSpiceLevel !== undefined && dish.spice_level > filters.maxSpiceLevel) continue;
    if (queryTerm && !dish.name.toLowerCase().includes(queryTerm)) continue;

    const eta = computeEta({
      prepMinutes: dish.prep_minutes,
      restaurantLat: rest.lat,
      restaurantLng: rest.lng,
      userLat: profile.lat,
      userLng: profile.lng,
    });

    items.push({
      ...dish,
      eta_minutes: eta.etaMinutes,
      travel_minutes: eta.travelMinutes,
      distance_km: eta.distanceKm,
      safe: safety.safe,
      safety_reasons: safety.reasons,
    });
  }

  return {
    restaurant: {
      ...rest,
      distance_km: baseEta.distanceKm,
      travel_minutes: baseEta.travelMinutes,
    },
    total_dishes: dishRes.rows.length,
    safe_dishes_count: safeCount,
    blocked_dishes_count: blockedCount,
    dishes: items,
  };
}

export interface CartItemView {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  safe: boolean;
  safety_reasons: SafetyBlockReason[];
}

export interface BudgetStatus {
  default_budget: number;
  within_budget: boolean;
  over_budget_by: number;
  warning: string | null;
}

export interface CartView {
  cart_id: string | null;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
  } | null;
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  budget_status: BudgetStatus;
  requires_high_value_confirmation: boolean;
}

function buildBudgetStatus(total: number, defaultBudget: number): BudgetStatus {
  const overBy = Math.max(0, total - defaultBudget);
  const withinBudget = overBy === 0;
  return {
    default_budget: defaultBudget,
    within_budget: withinBudget,
    over_budget_by: overBy,
    warning: withinBudget
      ? null
      : `Cart total Rs ${total} exceeds your default budget of Rs ${defaultBudget} by Rs ${overBy}.`,
  };
}

async function loadCartViewWithProfile(
  userId: string,
  profile: ProfileRecord,
): Promise<CartView> {
  const pool = getPool();
  const cartRes = await pool.query<{
    cart_id: string;
    restaurant_id: string;
    restaurant_name: string;
    city: string;
    cuisine: string;
    lat: number;
    lng: number;
    is_open: boolean;
  }>(
    `
    SELECT
      c.id AS cart_id,
      r.id AS restaurant_id,
      r.name AS restaurant_name,
      r.city,
      r.cuisine,
      r.lat,
      r.lng,
      r.is_open
    FROM carts c
    JOIN restaurants r ON r.id = c.restaurant_id
    WHERE c.user_id = $1
    `,
    [userId],
  );

  const cart = cartRes.rows[0];
  if (!cart) {
    return {
      cart_id: null,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      budget_status: buildBudgetStatus(0, profile.default_budget),
      requires_high_value_confirmation: false,
    };
  }

  const itemRes = await pool.query<DishRow & { quantity: number }>(
    `
    SELECT d.*, ci.quantity
    FROM cart_items ci
    JOIN dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = $1
    ORDER BY ci.created_at ASC, d.id ASC
    `,
    [cart.cart_id],
  );

  if (itemRes.rows.length === 0) {
    return {
      cart_id: cart.cart_id,
      restaurant: {
        id: cart.restaurant_id,
        name: cart.restaurant_name,
        city: cart.city,
        cuisine: cart.cuisine,
        is_open: cart.is_open,
      },
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      budget_status: buildBudgetStatus(0, profile.default_budget),
      requires_high_value_confirmation: false,
    };
  }

  let subtotal = 0;
  let itemCount = 0;
  let maxPrep = 0;
  const items: CartItemView[] = itemRes.rows.map((row) => {
    const safety = evaluateDishSafety(row, profile);
    const lineTotal = row.price * row.quantity;
    subtotal += lineTotal;
    itemCount += row.quantity;
    if (row.prep_minutes > maxPrep) maxPrep = row.prep_minutes;

    return {
      dish_id: row.id,
      name: row.name,
      unit_price: row.price,
      quantity: row.quantity,
      line_total: lineTotal,
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly,
      spice_level: row.spice_level,
      allergens: row.allergens,
      prep_minutes: row.prep_minutes,
      safe: safety.safe,
      safety_reasons: safety.reasons,
    };
  });

  const eta = computeEta({
    prepMinutes: maxPrep,
    restaurantLat: cart.lat,
    restaurantLng: cart.lng,
    userLat: profile.lat,
    userLng: profile.lng,
  });
  const deliveryFee = computeDeliveryFee(subtotal);
  const total = subtotal + deliveryFee;

  return {
    cart_id: cart.cart_id,
    restaurant: {
      id: cart.restaurant_id,
      name: cart.restaurant_name,
      city: cart.city,
      cuisine: cart.cuisine,
      is_open: cart.is_open,
    },
    items,
    item_count: itemCount,
    subtotal,
    delivery_fee: deliveryFee,
    total,
    eta_minutes: eta.etaMinutes,
    budget_status: buildBudgetStatus(total, profile.default_budget),
    requires_high_value_confirmation: total > HIGH_VALUE_THRESHOLD_INR,
  };
}

export async function viewCart(userId: string): Promise<CartView> {
  const { profile } = await getUserWithProfile(userId);
  return loadCartViewWithProfile(userId, profile);
}

export async function addToCart(
  userId: string,
  input: { dishId: string; quantity?: number; replaceCart?: boolean },
): Promise<CartView> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new AppError(
      400,
      'INVALID_QUANTITY',
      'Quantity must be an integer between 0 and 50 (use 0 to remove an item).',
    );
  }

  if (quantity === 0) {
    return updateCartItemQuantity(userId, input.dishId, 0);
  }

  const { profile } = await getUserWithProfile(userId);

  await withTransaction(async (client) => {
    const dishRes = await client.query<
      DishRow & {
        restaurant_name: string;
        restaurant_is_open: boolean;
      }
    >(
      `
      SELECT d.*, r.name AS restaurant_name, r.is_open AS restaurant_is_open
      FROM dishes d
      JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.id = $1
      `,
      [input.dishId],
    );

    const dish = dishRes.rows[0];
    if (!dish) {
      throw new AppError(404, 'DISH_NOT_FOUND', `Dish "${input.dishId}" not found.`);
    }

    if (!dish.restaurant_is_open) {
      throw new AppError(
        409,
        'RESTAURANT_CLOSED',
        `Restaurant "${dish.restaurant_name}" (${dish.restaurant_id}) is currently closed and cannot take orders.`,
        { restaurantId: dish.restaurant_id, restaurantName: dish.restaurant_name },
      );
    }

    const safety = evaluateDishSafety(dish, profile);
    if (!safety.safe) {
      throw new AppError(
        422,
        'SAFETY_BLOCK',
        safety.reasons.map((r) => r.message).join(' '),
        {
          dishId: dish.id,
          dishName: dish.name,
          reasons: safety.reasons,
        },
      );
    }

    const existingCartRes = await client.query<{
      id: string;
      restaurant_id: string;
      restaurant_name: string;
    }>(
      `
      SELECT c.id, c.restaurant_id, r.name AS restaurant_name
      FROM carts c
      JOIN restaurants r ON r.id = c.restaurant_id
      WHERE c.user_id = $1
      FOR UPDATE OF c
      `,
      [userId],
    );

    let cartId: string;
    const existingCart = existingCartRes.rows[0];

    if (!existingCart) {
      const insertCart = await client.query<{ id: string }>(
        `INSERT INTO carts (user_id, restaurant_id) VALUES ($1, $2) RETURNING id`,
        [userId, dish.restaurant_id],
      );
      cartId = insertCart.rows[0]!.id;
    } else if (existingCart.restaurant_id !== dish.restaurant_id) {
      if (!input.replaceCart) {
        throw new AppError(
          409,
          'DIFFERENT_RESTAURANT',
          `Your cart already contains items from "${existingCart.restaurant_name}" (${existingCart.restaurant_id}). You can only order from one restaurant at a time. Clear your cart or set replaceCart=true to switch to "${dish.restaurant_name}" (${dish.restaurant_id}).`,
          {
            currentRestaurantId: existingCart.restaurant_id,
            currentRestaurantName: existingCart.restaurant_name,
            requestedRestaurantId: dish.restaurant_id,
            requestedRestaurantName: dish.restaurant_name,
          },
        );
      }
      await client.query(`DELETE FROM cart_items WHERE cart_id = $1`, [existingCart.id]);
      await client.query(
        `UPDATE carts SET restaurant_id = $1, updated_at = NOW() WHERE id = $2`,
        [dish.restaurant_id, existingCart.id],
      );
      cartId = existingCart.id;
    } else {
      cartId = existingCart.id;
      await client.query(`UPDATE carts SET updated_at = NOW() WHERE id = $1`, [cartId]);
    }

    const existingItemRes = await client.query<{ quantity: number }>(
      `SELECT quantity FROM cart_items WHERE cart_id = $1 AND dish_id = $2`,
      [cartId, dish.id],
    );
    const nextQuantity = (existingItemRes.rows[0]?.quantity ?? 0) + quantity;
    if (nextQuantity > 50) {
      throw new AppError(
        400,
        'INVALID_QUANTITY',
        'Total quantity for a single dish cannot exceed 50.',
      );
    }

    await client.query(
      `
      INSERT INTO cart_items (cart_id, dish_id, quantity)
      VALUES ($1, $2, $3)
      ON CONFLICT (cart_id, dish_id) DO UPDATE SET
        quantity = EXCLUDED.quantity,
        updated_at = NOW()
      `,
      [cartId, dish.id, nextQuantity],
    );
  });

  return loadCartViewWithProfile(userId, profile);
}

export async function updateCartItemQuantity(
  userId: string,
  dishId: string,
  quantity: number,
): Promise<CartView> {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new AppError(400, 'INVALID_QUANTITY', 'Quantity must be an integer between 0 and 50.');
  }

  const { profile } = await getUserWithProfile(userId);

  await withTransaction(async (client) => {
    const cartRes = await client.query<{ id: string; restaurant_id: string }>(
      `SELECT id, restaurant_id FROM carts WHERE user_id = $1 FOR UPDATE`,
      [userId],
    );
    const cart = cartRes.rows[0];
    if (!cart) {
      throw new AppError(404, 'CART_EMPTY', 'Your cart is empty.');
    }

    if (quantity === 0) {
      const del = await client.query(
        `DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2 RETURNING id`,
        [cart.id, dishId],
      );
      if (del.rowCount === 0) {
        throw new AppError(404, 'CART_ITEM_NOT_FOUND', `Dish "${dishId}" is not in your cart.`);
      }
      const rem = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM cart_items WHERE cart_id = $1`,
        [cart.id],
      );
      if (Number(rem.rows[0]?.count ?? 0) === 0) {
        await client.query(`DELETE FROM carts WHERE id = $1`, [cart.id]);
      }
      return;
    }

    const dishRes = await client.query<DishRow & { restaurant_is_open: boolean }>(
      `
      SELECT d.*, r.is_open AS restaurant_is_open
      FROM dishes d
      JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.id = $1
      `,
      [dishId],
    );
    const dish = dishRes.rows[0];
    if (!dish) {
      throw new AppError(404, 'DISH_NOT_FOUND', `Dish "${dishId}" not found.`);
    }
    if (!dish.restaurant_is_open) {
      throw new AppError(409, 'RESTAURANT_CLOSED', 'Restaurant is currently closed.');
    }

    const safety = evaluateDishSafety(dish, profile);
    if (!safety.safe) {
      throw new AppError(422, 'SAFETY_BLOCK', safety.reasons.map((r) => r.message).join(' '), {
        reasons: safety.reasons,
      });
    }

    const upd = await client.query(
      `UPDATE cart_items SET quantity = $1, updated_at = NOW() WHERE cart_id = $2 AND dish_id = $3 RETURNING id`,
      [quantity, cart.id, dishId],
    );
    if (upd.rowCount === 0) {
      throw new AppError(404, 'CART_ITEM_NOT_FOUND', `Dish "${dishId}" is not in your cart.`);
    }
    await client.query(`UPDATE carts SET updated_at = NOW() WHERE id = $1`, [cart.id]);
  });

  return loadCartViewWithProfile(userId, profile);
}

export async function clearCart(userId: string): Promise<CartView> {
  const pool = getPool();
  await pool.query(`DELETE FROM carts WHERE user_id = $1`, [userId]);
  return viewCart(userId);
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
  };
  items: CartItemView[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  delivery_address: string;
  warnings: string[];
  budget_status: BudgetStatus;
  requires_extra_confirmation: boolean;
  requires_high_value_confirmation: boolean;
  high_value_threshold: number;
}

export async function previewOrder(
  userId: string,
  input: { deliveryAddress?: string; budgetLimit?: number } = {},
): Promise<OrderPreview> {
  const { profile } = await getUserWithProfile(userId);
  const cart = await loadCartViewWithProfile(userId, profile);

  if (!cart.restaurant || cart.items.length === 0 || cart.eta_minutes === null) {
    throw new AppError(400, 'CART_EMPTY', 'Cannot preview order: your cart is empty.');
  }

  if (!cart.restaurant.is_open) {
    throw new AppError(
      409,
      'RESTAURANT_CLOSED',
      `Restaurant "${cart.restaurant.name}" is currently closed and cannot take orders.`,
    );
  }

  const unsafeItems = cart.items.filter((i) => !i.safe);
  if (unsafeItems.length > 0) {
    throw new AppError(
      422,
      'SAFETY_BLOCK',
      'Cart contains items that violate your current diet or allergen settings.',
      {
        blockedItems: unsafeItems.map((i) => ({
          dishId: i.dish_id,
          name: i.name,
          reasons: i.safety_reasons,
        })),
      },
    );
  }

  const customAddress = input.deliveryAddress?.trim();
  const usedProfileAddress = !customAddress;
  const deliveryAddress = customAddress || profile.address;
  const requiresHighValue = cart.total > HIGH_VALUE_THRESHOLD_INR;
  const maxPrepMinutes = Math.max(...cart.items.map((i) => i.prep_minutes));

  const warnings: string[] = [];
  if (!cart.budget_status.within_budget && cart.budget_status.warning) {
    warnings.push(cart.budget_status.warning);
  }
  if (
    input.budgetLimit !== undefined &&
    input.budgetLimit > 0 &&
    cart.total > input.budgetLimit
  ) {
    warnings.push(
      `Order total Rs ${cart.total} exceeds your stated budget limit of Rs ${input.budgetLimit} by Rs ${cart.total - input.budgetLimit}.`,
    );
  }
  if (requiresHighValue) {
    warnings.push(
      `High-value order: total Rs ${cart.total} exceeds Rs ${HIGH_VALUE_THRESHOLD_INR} and requires explicit extra confirmation before placing.`,
    );
  }

  const snapshot: ConfirmationSnapshot = {
    restaurant_id: cart.restaurant.id,
    restaurant_name: cart.restaurant.name,
    items: cart.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      unit_price: i.unit_price,
      quantity: i.quantity,
      line_total: i.line_total,
      prep_minutes: i.prep_minutes,
    })),
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    max_prep_minutes: maxPrepMinutes,
    eta_minutes: cart.eta_minutes,
    delivery_address: deliveryAddress,
    used_profile_address: usedProfileAddress,
    delivery_lat: profile.lat,
    delivery_lng: profile.lng,
  };

  const pool = getPool();
  const res = await pool.query<{ id: string; expires_at: Date }>(
    `
    INSERT INTO confirmations (
      user_id, restaurant_id, cart_snapshot, total_amount, requires_high_value_ack, expires_at
    )
    VALUES ($1, $2, $3::jsonb, $4, $5, NOW() + ($6::int * INTERVAL '1 minute'))
    RETURNING id, expires_at
    `,
    [
      userId,
      cart.restaurant.id,
      JSON.stringify(snapshot),
      cart.total,
      requiresHighValue,
      CONFIRMATION_TTL_MINUTES,
    ],
  );

  const row = res.rows[0]!;
  return {
    confirmation_id: row.id,
    expires_at: new Date(row.expires_at).toISOString(),
    restaurant: {
      id: cart.restaurant.id,
      name: cart.restaurant.name,
      city: cart.restaurant.city,
    },
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    delivery_address: deliveryAddress,
    warnings,
    budget_status: cart.budget_status,
    requires_extra_confirmation: requiresHighValue,
    requires_high_value_confirmation: requiresHighValue,
    high_value_threshold: HIGH_VALUE_THRESHOLD_INR,
  };
}

interface ConfirmationSnapshot {
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    prep_minutes: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  max_prep_minutes: number;
  eta_minutes: number;
  delivery_address: string;
  used_profile_address?: boolean;
  delivery_lat: number;
  delivery_lng: number;
}

export interface OrderView {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  subtotal_amount: number;
  delivery_fee: number;
  total_amount: number;
  eta_minutes: number;
  delivery_address: string;
  placed_at: string;
  accepted_at: string;
  preparing_at: string;
  out_for_delivery_at: string;
  delivered_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  items: Array<{
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  events: OrderTimelineEvent[];
}

interface OrderDbRow extends OrderMilestones {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  subtotal_amount: number;
  delivery_fee: number;
  total_amount: number;
  eta_minutes: number;
  delivery_address: string;
  cancel_reason: string | null;
}

function formatOrderView(
  row: OrderDbRow,
  items: Array<{
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
  }>,
  now: Date = new Date(),
): OrderView {
  const milestones: OrderMilestones = {
    placed_at: new Date(row.placed_at),
    accepted_at: new Date(row.accepted_at),
    preparing_at: new Date(row.preparing_at),
    out_for_delivery_at: new Date(row.out_for_delivery_at),
    delivered_at: new Date(row.delivered_at),
    cancelled_at: row.cancelled_at ? new Date(row.cancelled_at) : null,
  };
  const currentStatus = computeOrderStatus(milestones, now);
  const events = computeReachedEvents(milestones, row.cancel_reason, now);

  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    status: currentStatus,
    subtotal_amount: row.subtotal_amount,
    delivery_fee: row.delivery_fee,
    total_amount: row.total_amount,
    eta_minutes: row.eta_minutes,
    delivery_address: row.delivery_address,
    placed_at: milestones.placed_at.toISOString(),
    accepted_at: milestones.accepted_at.toISOString(),
    preparing_at: milestones.preparing_at.toISOString(),
    out_for_delivery_at: milestones.out_for_delivery_at.toISOString(),
    delivered_at: milestones.delivered_at.toISOString(),
    cancelled_at: milestones.cancelled_at ? milestones.cancelled_at.toISOString() : null,
    cancel_reason: row.cancel_reason,
    items: items.map((i) => ({
      ...i,
      line_total: i.unit_price * i.quantity,
    })),
    events,
  };
}

export async function getConfirmationForUser(
  userId: string,
  confirmationId: string,
): Promise<{
  id: string;
  total_amount: number;
  requires_high_value_ack: boolean;
  expires_at: Date;
  used_at: Date | null;
}> {
  const pool = getPool();
  const res = await pool.query<{
    id: string;
    user_id: string;
    total_amount: number;
    requires_high_value_ack: boolean;
    expires_at: Date;
    used_at: Date | null;
  }>(
    `SELECT id, user_id, total_amount, requires_high_value_ack, expires_at, used_at FROM confirmations WHERE id = $1`,
    [confirmationId],
  );
  const conf = res.rows[0];
  if (!conf || conf.user_id !== userId) {
    throw new AppError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation not found.');
  }
  if (conf.used_at !== null) {
    throw new AppError(
      409,
      'CONFIRMATION_ALREADY_USED',
      'This confirmation ID has already been used.',
    );
  }
  if (new Date(conf.expires_at).getTime() <= Date.now()) {
    throw new AppError(
      409,
      'CONFIRMATION_EXPIRED',
      'This confirmation ID has expired. Call preview_order again.',
    );
  }
  return conf;
}

export async function placeOrder(
  userId: string,
  input: { confirmationId: string; highValueConfirmed?: boolean },
): Promise<OrderView> {
  if (!input.confirmationId) {
    throw new AppError(
      400,
      'CONFIRMATION_REQUIRED',
      'A valid confirmation_id from preview_order is required before placing an order.',
    );
  }

  const { profile } = await getUserWithProfile(userId);

  const orderId = await withTransaction(async (client) => {
    const confRes = await client.query<{
      id: string;
      user_id: string;
      restaurant_id: string;
      cart_snapshot: ConfirmationSnapshot;
      total_amount: number;
      requires_high_value_ack: boolean;
      expires_at: Date;
      used_at: Date | null;
    }>(
      `SELECT * FROM confirmations WHERE id = $1 FOR UPDATE`,
      [input.confirmationId],
    );

    const conf = confRes.rows[0];
    if (!conf || conf.user_id !== userId) {
      throw new AppError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation not found.');
    }

    if (conf.used_at !== null) {
      throw new AppError(
        409,
        'CONFIRMATION_ALREADY_USED',
        'This confirmation ID has already been used.',
      );
    }

    if (new Date(conf.expires_at).getTime() <= Date.now()) {
      throw new AppError(
        409,
        'CONFIRMATION_EXPIRED',
        'This confirmation ID has expired. Call preview_order again.',
      );
    }

    const snapshot = conf.cart_snapshot;

    // Check if user's profile address/coordinates changed since preview
    if (
      snapshot.delivery_lat !== profile.lat ||
      snapshot.delivery_lng !== profile.lng ||
      (snapshot.used_profile_address && snapshot.delivery_address !== profile.address)
    ) {
      throw new AppError(
        409,
        'ADDRESS_CHANGED',
        'Your delivery address or coordinates changed after preview_order. Call preview_order again.',
      );
    }

    const restRes = await client.query<{ is_open: boolean; name: string }>(
      `SELECT is_open, name FROM restaurants WHERE id = $1`,
      [conf.restaurant_id],
    );
    const rest = restRes.rows[0];
    if (!rest || !rest.is_open) {
      throw new AppError(
        409,
        'RESTAURANT_CLOSED',
        `Restaurant "${rest?.name ?? conf.restaurant_id}" is closed and cannot take orders.`,
      );
    }

    // Verify cart still matches confirmation snapshot
    const currentCart = await client.query<{
      dish_id: string;
      quantity: number;
      restaurant_id: string;
    }>(
      `
      SELECT ci.dish_id, ci.quantity, c.restaurant_id
      FROM carts c
      JOIN cart_items ci ON ci.cart_id = c.id
      WHERE c.user_id = $1
      ORDER BY ci.dish_id ASC
      `,
      [userId],
    );

    const snapSig = [...snapshot.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => `${i.dish_id}:${i.quantity}`)
      .join('|');
    const cartSig = [...currentCart.rows]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => `${i.dish_id}:${i.quantity}`)
      .join('|');

    if (
      currentCart.rows.length === 0 ||
      currentCart.rows[0]!.restaurant_id !== conf.restaurant_id ||
      snapSig !== cartSig
    ) {
      throw new AppError(
        409,
        'CART_MODIFIED',
        'Your cart changed after the preview was generated. Call preview_order again.',
      );
    }

    // Re-evaluate safety and live prices on every dish in snapshot
    const dishIds = snapshot.items.map((i) => i.dish_id);
    const dishesRes = await client.query<DishRow>(
      `SELECT * FROM dishes WHERE id = ANY($1::text[])`,
      [dishIds],
    );
    const dishMap = new Map(dishesRes.rows.map((d) => [d.id, d]));

    let liveSubtotal = 0;
    for (const item of snapshot.items) {
      const dish = dishMap.get(item.dish_id);
      if (!dish) {
        throw new AppError(404, 'DISH_NOT_FOUND', `Dish "${item.dish_id}" no longer exists.`);
      }
      const safety = evaluateDishSafety(dish, profile);
      if (!safety.safe) {
        throw new AppError(422, 'SAFETY_BLOCK', safety.reasons.map((r) => r.message).join(' '), {
          dishId: dish.id,
          reasons: safety.reasons,
        });
      }
      if (dish.price !== item.unit_price) {
        throw new AppError(
          409,
          'PRICE_CHANGED',
          `Price of "${dish.name}" changed from Rs ${item.unit_price} to Rs ${dish.price}. Call preview_order again.`,
        );
      }
      liveSubtotal += dish.price * item.quantity;
    }

    const liveTotal = liveSubtotal + computeDeliveryFee(liveSubtotal);
    if (liveTotal !== conf.total_amount) {
      throw new AppError(
        409,
        'PRICE_CHANGED',
        `Order total changed from Rs ${conf.total_amount} to Rs ${liveTotal}. Call preview_order again.`,
      );
    }

    if (
      (conf.requires_high_value_ack || liveTotal > HIGH_VALUE_THRESHOLD_INR) &&
      input.highValueConfirmed !== true
    ) {
      throw new AppError(
        409,
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        `Order total is Rs ${conf.total_amount}, which exceeds Rs ${HIGH_VALUE_THRESHOLD_INR}. Please ask the user to explicitly confirm this high-value order, then call place_order again with confirm_high_value=true.`,
        {
          totalAmount: conf.total_amount,
          threshold: HIGH_VALUE_THRESHOLD_INR,
        },
      );
    }

    const placedAt = new Date();
    const schedule = buildOrderSchedule(
      placedAt,
      snapshot.max_prep_minutes,
      snapshot.eta_minutes,
    );

    const orderInsert = await client.query<{ id: string }>(
      `
      INSERT INTO orders (
        user_id, restaurant_id, confirmation_id, status,
        subtotal_amount, delivery_fee, total_amount, eta_minutes,
        delivery_address, delivery_lat, delivery_lng,
        placed_at, accepted_at, preparing_at, out_for_delivery_at, delivered_at
      )
      VALUES ($1, $2, $3, 'PLACED', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING id
      `,
      [
        userId,
        conf.restaurant_id,
        conf.id,
        snapshot.subtotal,
        snapshot.delivery_fee,
        snapshot.total,
        snapshot.eta_minutes,
        snapshot.delivery_address,
        snapshot.delivery_lat,
        snapshot.delivery_lng,
        schedule.placed_at,
        schedule.accepted_at,
        schedule.preparing_at,
        schedule.out_for_delivery_at,
        schedule.delivered_at,
      ],
    );

    const createdOrderId = orderInsert.rows[0]!.id;

    for (const item of snapshot.items) {
      await client.query(
        `
        INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity)
        VALUES ($1, $2, $3, $4, $5)
        `,
        [createdOrderId, item.dish_id, item.name, item.unit_price, item.quantity],
      );
    }

    await client.query(
      `
      INSERT INTO order_events (order_id, status, occurred_at, note)
      VALUES ($1, 'PLACED', $2, 'Order placed by customer.')
      `,
      [createdOrderId, schedule.placed_at],
    );

    await client.query(`UPDATE confirmations SET used_at = NOW() WHERE id = $1`, [conf.id]);
    await client.query(`DELETE FROM carts WHERE user_id = $1`, [userId]);

    return createdOrderId;
  });

  return getOrderById(userId, orderId);
}

async function syncOrderEvents(
  row: OrderDbRow,
  now: Date = new Date(),
): Promise<void> {
  const milestones: OrderMilestones = {
    placed_at: new Date(row.placed_at),
    accepted_at: new Date(row.accepted_at),
    preparing_at: new Date(row.preparing_at),
    out_for_delivery_at: new Date(row.out_for_delivery_at),
    delivered_at: new Date(row.delivered_at),
    cancelled_at: row.cancelled_at ? new Date(row.cancelled_at) : null,
  };
  const currentStatus = computeOrderStatus(milestones, now);
  if (currentStatus === row.status) return;

  const pool = getPool();
  const reached = computeReachedEvents(milestones, row.cancel_reason, now);
  for (const ev of reached) {
    await pool.query(
      `
      INSERT INTO order_events (order_id, status, occurred_at, note)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (order_id, status) DO NOTHING
      `,
      [row.id, ev.status, ev.occurred_at, ev.note],
    );
  }
  await pool.query(`UPDATE orders SET status = $1 WHERE id = $2 AND status <> 'CANCELLED'`, [
    currentStatus,
    row.id,
  ]);
}

export async function getOrderById(
  userId: string,
  orderId: string,
  now: Date = new Date(),
): Promise<OrderView> {
  const pool = getPool();
  const res = await pool.query<OrderDbRow>(
    `
    SELECT o.*, r.name AS restaurant_name
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    WHERE o.id = $1 AND o.user_id = $2
    `,
    [orderId, userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'ORDER_NOT_FOUND', `Order "${orderId}" not found.`);
  }

  await syncOrderEvents(row, now);

  const itemsRes = await pool.query<{
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
  }>(
    `SELECT dish_id, dish_name, unit_price, quantity FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
    [row.id],
  );

  return formatOrderView(row, itemsRes.rows, now);
}

export async function listOrders(userId: string, now: Date = new Date()): Promise<OrderView[]> {
  const pool = getPool();
  const res = await pool.query<OrderDbRow>(
    `
    SELECT o.*, r.name AS restaurant_name
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    WHERE o.user_id = $1
    ORDER BY o.placed_at DESC
    `,
    [userId],
  );

  if (res.rows.length === 0) return [];

  const orderIds = res.rows.map((r) => r.id);
  const itemsRes = await pool.query<{
    order_id: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
  }>(
    `SELECT order_id, dish_id, dish_name, unit_price, quantity FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id ASC`,
    [orderIds],
  );

  const itemsByOrder = new Map<
    string,
    Array<{ dish_id: string; dish_name: string; unit_price: number; quantity: number }>
  >();
  for (const item of itemsRes.rows) {
    const arr = itemsByOrder.get(item.order_id);
    if (arr) arr.push(item);
    else itemsByOrder.set(item.order_id, [item]);
  }

  const views: OrderView[] = [];
  for (const row of res.rows) {
    await syncOrderEvents(row, now);
    views.push(formatOrderView(row, itemsByOrder.get(row.id) ?? [], now));
  }
  return views;
}

export async function cancelOrder(
  userId: string,
  orderId: string,
  reason?: string,
  now: Date = new Date(),
): Promise<OrderView> {
  await withTransaction(async (client) => {
    const res = await client.query<OrderDbRow>(
      `
      SELECT o.*, r.name AS restaurant_name
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.user_id = $2
      FOR UPDATE OF o
      `,
      [orderId, userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'ORDER_NOT_FOUND', `Order "${orderId}" not found.`);
    }

    const milestones: OrderMilestones = {
      placed_at: new Date(row.placed_at),
      accepted_at: new Date(row.accepted_at),
      preparing_at: new Date(row.preparing_at),
      out_for_delivery_at: new Date(row.out_for_delivery_at),
      delivered_at: new Date(row.delivered_at),
      cancelled_at: row.cancelled_at ? new Date(row.cancelled_at) : null,
    };

    const check = canCancelOrder(milestones, now);
    if (!check.allowed) {
      throw new AppError(
        409,
        'ORDER_NOT_CANCELLABLE',
        check.reason ?? 'Order cannot be cancelled at its current stage.',
        { status: check.currentStatus },
      );
    }

    const cancelReason = reason?.trim() || 'Cancelled by customer.';
    await client.query(
      `
      UPDATE orders
      SET status = 'CANCELLED', cancelled_at = $1, cancel_reason = $2
      WHERE id = $3
      `,
      [now, cancelReason, row.id],
    );

    await client.query(
      `
      INSERT INTO order_events (order_id, status, occurred_at, note)
      VALUES ($1, 'CANCELLED', $2, $3)
      ON CONFLICT (order_id, status) DO NOTHING
      `,
      [row.id, now, cancelReason],
    );
  });

  return getOrderById(userId, orderId, now);
}

/**
 * Simulator helper: advances an active order's stored milestone timestamps so the
 * next lifecycle stage is reached immediately while preserving timestamp-driven status.
 */
export async function advanceOrderStage(
  userId: string,
  orderId: string,
  now: Date = new Date(),
): Promise<OrderView> {
  await withTransaction(async (client) => {
    const res = await client.query<OrderDbRow>(
      `
      SELECT o.*, r.name AS restaurant_name
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.user_id = $2
      FOR UPDATE OF o
      `,
      [orderId, userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'ORDER_NOT_FOUND', `Order "${orderId}" not found.`);
    }

    const milestones: OrderMilestones = {
      placed_at: new Date(row.placed_at),
      accepted_at: new Date(row.accepted_at),
      preparing_at: new Date(row.preparing_at),
      out_for_delivery_at: new Date(row.out_for_delivery_at),
      delivered_at: new Date(row.delivered_at),
      cancelled_at: row.cancelled_at ? new Date(row.cancelled_at) : null,
    };

    const current = computeOrderStatus(milestones, now);
    if (current === 'CANCELLED' || current === 'DELIVERED') {
      return;
    }

    const targetCol: Record<string, string> = {
      PLACED: 'accepted_at',
      ACCEPTED: 'preparing_at',
      PREPARING: 'out_for_delivery_at',
      OUT_FOR_DELIVERY: 'delivered_at',
    };
    const col = targetCol[current];
    if (col) {
      await client.query(`UPDATE orders SET ${col} = $1 WHERE id = $2`, [now, row.id]);
    }
  });

  return getOrderById(userId, orderId, now);
}

export interface UsualRecommendation {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  price: number;
  order_count: number;
  prompt_label: string;
}

/**
 * Returns "your usual from X?" recommendations from the user's non-cancelled past
 * orders, verified against current diet, allergens, and restaurant open status.
 */
export async function getUsualRecommendations(userId: string): Promise<{
  meal_period: string;
  usuals: UsualRecommendation[];
}> {
  const { profile } = await getUserWithProfile(userId);
  const pool = getPool();

  const hour = new Date().getHours();
  const mealPeriod =
    hour < 11 ? 'Breakfast' : hour < 16 ? 'Lunch' : hour < 19 ? 'Evening Snacks' : 'Dinner';

  const res = await pool.query<
    DishRow & {
      restaurant_name: string;
      restaurant_city: string;
      cuisine: string;
      is_open: boolean;
      order_count: string;
      last_ordered: Date;
    }
  >(
    `
    SELECT
      d.*,
      r.name AS restaurant_name,
      r.city AS restaurant_city,
      r.cuisine,
      r.is_open,
      COUNT(*)::text AS order_count,
      MAX(o.placed_at) AS last_ordered
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    JOIN dishes d ON d.id = oi.dish_id
    JOIN restaurants r ON r.id = d.restaurant_id
    WHERE o.user_id = $1
      AND o.status <> 'CANCELLED'
      AND r.city = $2
    GROUP BY d.id, r.id
    ORDER BY COUNT(*) DESC, MAX(o.placed_at) DESC
    LIMIT 15
    `,
    [userId, profile.city],
  );

  const usuals: UsualRecommendation[] = [];
  for (const row of res.rows) {
    if (!row.is_open) continue;
    const safety = evaluateDishSafety(row, profile);
    if (!safety.safe) continue;
    usuals.push({
      dish_id: row.id,
      dish_name: row.name,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      cuisine: row.cuisine,
      price: row.price,
      order_count: Number(row.order_count),
      prompt_label: `Order my usual ${row.name} from ${row.restaurant_name}`,
    });
    if (usuals.length >= 4) break;
  }

  return { meal_period: mealPeriod, usuals };
}
