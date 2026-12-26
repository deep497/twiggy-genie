import crypto from 'node:crypto';
import { getPool, withTransaction } from '../db/pool.js';
import { getUserWithProfile } from './auth.js';
import {
  CONFIRMATION_TTL_MINUTES,
  getOrderById,
  HIGH_VALUE_THRESHOLD_INR,
  type OrderView,
} from './commerce.js';
import { AppError } from './errors.js';
import { computeDeliveryFee, computeEta } from './eta.js';
import { buildOrderSchedule } from './lifecycle.js';
import {
  type Diet,
  evaluateDishSafety,
  isValidDiet,
  normalizeAllergenList,
} from './safety.js';

export interface GroupAllergenConflict {
  allergen: string;
  dish_id: string;
  dish_name: string;
  added_by: string;
  affected_participants: string[];
  warning: string;
}

export interface GroupOrderItemView {
  id: string;
  dish_id: string;
  dish_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  participant_name: string;
  participant_diet: Diet;
  participant_allergens: string[];
  allergens: string[];
  veg_type: string;
}

export interface GroupOrderView {
  id: string;
  share_code: string;
  status: 'OPEN' | 'PLACED' | 'CANCELLED';
  order_id: string | null;
  is_host: boolean;
  host_name: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
  };
  items: GroupOrderItemView[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  allergen_conflicts: GroupAllergenConflict[];
  requires_high_value_confirmation: boolean;
}

export interface GroupOrderPreview {
  confirmation_id: string;
  expires_at: string;
  share_code: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
  };
  items: GroupOrderItemView[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  delivery_address: string;
  allergen_conflicts: GroupAllergenConflict[];
  warnings: string[];
  requires_extra_confirmation: boolean;
}

function computeGroupAllergenConflicts(
  items: Array<{
    dish_id: string;
    dish_name: string;
    participant_name: string;
    allergens: string[];
    participant_allergens: string[];
  }>,
  hostInfo: { name: string; allergens: string[] },
): GroupAllergenConflict[] {
  const allergenToPeople = new Map<string, Set<string>>();

  for (const a of normalizeAllergenList(hostInfo.allergens)) {
    const set = allergenToPeople.get(a) ?? new Set<string>();
    set.add(`${hostInfo.name} (Host)`);
    allergenToPeople.set(a, set);
  }

  for (const item of items) {
    for (const a of normalizeAllergenList(item.participant_allergens)) {
      const set = allergenToPeople.get(a) ?? new Set<string>();
      set.add(item.participant_name);
      allergenToPeople.set(a, set);
    }
  }

  const conflicts: GroupAllergenConflict[] = [];
  const seenKey = new Set<string>();

  for (const item of items) {
    for (const dishAllergen of normalizeAllergenList(item.allergens)) {
      const affected = allergenToPeople.get(dishAllergen);
      if (!affected || affected.size === 0) continue;
      const people = [...affected];
      const key = `${item.dish_id}:${item.participant_name}:${dishAllergen}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      conflicts.push({
        allergen: dishAllergen,
        dish_id: item.dish_id,
        dish_name: item.dish_name,
        added_by: item.participant_name,
        affected_participants: people,
        warning: `Allergen conflict across group: "${item.dish_name}" (added by ${item.participant_name}) contains ${dishAllergen}, which conflicts with ${people.join(', ')}.`,
      });
    }
  }

  return conflicts;
}

export async function createGroupOrder(
  hostUserId: string,
  restaurantId: string,
): Promise<GroupOrderView> {
  await getUserWithProfile(hostUserId);
  const pool = getPool();

  const restRes = await pool.query<{ id: string; name: string; is_open: boolean }>(
    `SELECT id, name, is_open FROM restaurants WHERE id = $1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', `Restaurant "${restaurantId}" not found.`);
  }
  if (!rest.is_open) {
    throw new AppError(
      409,
      'RESTAURANT_CLOSED',
      `Restaurant "${rest.name}" is closed and cannot host a group order.`,
    );
  }

  const shareCode = crypto.randomBytes(5).toString('hex');
  await pool.query(
    `INSERT INTO group_orders (host_user_id, share_code, restaurant_id) VALUES ($1, $2, $3)`,
    [hostUserId, shareCode, restaurantId],
  );

  return getGroupOrder(shareCode, hostUserId);
}

export async function getGroupOrder(
  shareCode: string,
  viewerUserId?: string,
): Promise<GroupOrderView> {
  const pool = getPool();
  const groupRes = await pool.query<{
    id: string;
    host_user_id: string;
    share_code: string;
    restaurant_id: string;
    status: 'OPEN' | 'PLACED' | 'CANCELLED';
    order_id: string | null;
    host_name: string;
    host_allergens: string[];
    host_lat: number;
    host_lng: number;
    restaurant_name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    rest_lat: number;
    rest_lng: number;
  }>(
    `
    SELECT
      g.id, g.host_user_id, g.share_code, g.restaurant_id, g.status, g.order_id,
      u.name AS host_name, p.allergens AS host_allergens, p.lat AS host_lat, p.lng AS host_lng,
      r.name AS restaurant_name, r.city, r.cuisine, r.is_open, r.lat AS rest_lat, r.lng AS rest_lng
    FROM group_orders g
    JOIN users u ON u.id = g.host_user_id
    JOIN profiles p ON p.user_id = g.host_user_id
    JOIN restaurants r ON r.id = g.restaurant_id
    WHERE g.share_code = $1
    `,
    [shareCode],
  );

  const g = groupRes.rows[0];
  if (!g) {
    throw new AppError(404, 'GROUP_ORDER_NOT_FOUND', `Group order "${shareCode}" not found.`);
  }

  const itemRes = await pool.query<{
    id: string;
    dish_id: string;
    participant_name: string;
    participant_diet: Diet;
    participant_allergens: string[];
    quantity: number;
    dish_name: string;
    price: number;
    allergens: string[];
    veg_type: string;
    prep_minutes: number;
  }>(
    `
    SELECT
      gi.id, gi.dish_id, gi.participant_name, gi.participant_diet,
      gi.participant_allergens, gi.quantity,
      d.name AS dish_name, d.price, d.allergens, d.veg_type, d.prep_minutes
    FROM group_order_items gi
    JOIN dishes d ON d.id = gi.dish_id
    WHERE gi.group_order_id = $1
    ORDER BY gi.created_at ASC
    `,
    [g.id],
  );

  let subtotal = 0;
  let maxPrep = 15;
  const items: GroupOrderItemView[] = itemRes.rows.map((row) => {
    const lineTotal = row.price * row.quantity;
    subtotal += lineTotal;
    if (row.prep_minutes > maxPrep) maxPrep = row.prep_minutes;
    return {
      id: row.id,
      dish_id: row.dish_id,
      dish_name: row.dish_name,
      unit_price: row.price,
      quantity: row.quantity,
      line_total: lineTotal,
      participant_name: row.participant_name,
      participant_diet: row.participant_diet,
      participant_allergens: row.participant_allergens,
      allergens: row.allergens,
      veg_type: row.veg_type,
    };
  });

  const deliveryFee = computeDeliveryFee(subtotal);
  const total = subtotal + deliveryFee;
  const eta = computeEta({
    prepMinutes: itemRes.rows.length > 0 ? maxPrep : 15,
    restaurantLat: g.rest_lat,
    restaurantLng: g.rest_lng,
    userLat: g.host_lat,
    userLng: g.host_lng,
  });

  const allergenConflicts = computeGroupAllergenConflicts(items, {
    name: g.host_name,
    allergens: g.host_allergens,
  });

  return {
    id: g.id,
    share_code: g.share_code,
    status: g.status,
    order_id: g.order_id,
    is_host: viewerUserId === g.host_user_id,
    host_name: g.host_name,
    restaurant: {
      id: g.restaurant_id,
      name: g.restaurant_name,
      city: g.city,
      cuisine: g.cuisine,
      is_open: g.is_open,
    },
    items,
    subtotal,
    delivery_fee: deliveryFee,
    total,
    eta_minutes: eta.etaMinutes,
    allergen_conflicts: allergenConflicts,
    requires_high_value_confirmation: total > HIGH_VALUE_THRESHOLD_INR,
  };
}

export async function getGroupMenuForParticipant(
  shareCode: string,
  diet: Diet,
  allergens: string[],
) {
  const pool = getPool();
  const group = await getGroupOrder(shareCode);
  const dishesRes = await pool.query<{
    id: string;
    name: string;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    price: number;
    prep_minutes: number;
    rating: number;
  }>(
    `SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY rating DESC, price ASC`,
    [group.restaurant.id],
  );

  const normAllergens = normalizeAllergenList(allergens);
  return {
    restaurant: group.restaurant,
    dishes: dishesRes.rows.map((d) => {
      const safety = evaluateDishSafety(d, { diet, allergens: normAllergens });
      return {
        ...d,
        safe: safety.safe,
        safety_reasons: safety.reasons,
      };
    }),
  };
}

export async function addGroupOrderItem(
  shareCode: string,
  input: {
    participantName: string;
    diet: Diet;
    allergens: string[];
    dishId: string;
    quantity?: number;
  },
  viewerUserId?: string,
): Promise<GroupOrderView> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new AppError(400, 'INVALID_QUANTITY', 'Quantity must be between 1 and 50.');
  }
  if (!isValidDiet(input.diet)) {
    throw new AppError(400, 'INVALID_DIET', 'Invalid participant diet.');
  }
  const participantName = input.participantName.trim();
  if (!participantName) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Participant name is required.');
  }
  const normalizedAllergens = normalizeAllergenList(input.allergens);

  await withTransaction(async (client) => {
    const gRes = await client.query<{
      id: string;
      restaurant_id: string;
      status: string;
      is_open: boolean;
      restaurant_name: string;
    }>(
      `
      SELECT g.id, g.restaurant_id, g.status, r.is_open, r.name AS restaurant_name
      FROM group_orders g
      JOIN restaurants r ON r.id = g.restaurant_id
      WHERE g.share_code = $1
      FOR UPDATE OF g
      `,
      [shareCode],
    );
    const group = gRes.rows[0];
    if (!group) {
      throw new AppError(404, 'GROUP_ORDER_NOT_FOUND', `Group order "${shareCode}" not found.`);
    }
    if (group.status !== 'OPEN') {
      throw new AppError(409, 'GROUP_ORDER_CLOSED', 'This group order has already been placed.');
    }
    if (!group.is_open) {
      throw new AppError(
        409,
        'RESTAURANT_CLOSED',
        `Restaurant "${group.restaurant_name}" is currently closed.`,
      );
    }

    const dishRes = await client.query<{
      id: string;
      restaurant_id: string;
      name: string;
      veg_type: string;
      jain_friendly: boolean;
      allergens: string[];
    }>(`SELECT * FROM dishes WHERE id = $1`, [input.dishId]);
    const dish = dishRes.rows[0];
    if (!dish) {
      throw new AppError(404, 'DISH_NOT_FOUND', `Dish "${input.dishId}" not found.`);
    }
    if (dish.restaurant_id !== group.restaurant_id) {
      throw new AppError(
        409,
        'DIFFERENT_RESTAURANT',
        `Dish "${dish.name}" belongs to a different restaurant than this group order.`,
      );
    }

    const safety = evaluateDishSafety(dish, {
      diet: input.diet,
      allergens: normalizedAllergens,
    });
    if (!safety.safe) {
      throw new AppError(
        422,
        'SAFETY_BLOCK',
        `Blocked for ${participantName}: ${safety.reasons.map((r) => r.message).join(' ')}`,
        { participantName, dishId: dish.id, reasons: safety.reasons },
      );
    }

    await client.query(
      `
      INSERT INTO group_order_items (
        group_order_id, dish_id, participant_name, participant_diet, participant_allergens, quantity
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [group.id, dish.id, participantName, input.diet, normalizedAllergens, quantity],
    );
    await client.query(`UPDATE group_orders SET updated_at = NOW() WHERE id = $1`, [group.id]);
  });

  return getGroupOrder(shareCode, viewerUserId);
}

export async function removeGroupOrderItem(
  shareCode: string,
  itemId: string,
  viewerUserId?: string,
): Promise<GroupOrderView> {
  const pool = getPool();
  const gRes = await pool.query<{ id: string; status: string }>(
    `SELECT id, status FROM group_orders WHERE share_code = $1`,
    [shareCode],
  );
  const g = gRes.rows[0];
  if (!g) throw new AppError(404, 'GROUP_ORDER_NOT_FOUND', 'Group order not found.');
  if (g.status !== 'OPEN') {
    throw new AppError(409, 'GROUP_ORDER_CLOSED', 'Group order is already closed.');
  }
  await pool.query(`DELETE FROM group_order_items WHERE id = $1 AND group_order_id = $2`, [
    itemId,
    g.id,
  ]);
  return getGroupOrder(shareCode, viewerUserId);
}

interface GroupSnapshot {
  group_order_id: string;
  share_code: string;
  restaurant_id: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    prep_minutes: number;
    participant_name: string;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  max_prep_minutes: number;
  eta_minutes: number;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
}

export async function previewGroupOrder(
  hostUserId: string,
  shareCode: string,
  input: { deliveryAddress?: string } = {},
): Promise<GroupOrderPreview> {
  const pool = getPool();
  const ownerCheck = await pool.query<{ host_user_id: string; status: string }>(
    `SELECT host_user_id, status FROM group_orders WHERE share_code = $1`,
    [shareCode],
  );
  const row = ownerCheck.rows[0];
  if (!row) throw new AppError(404, 'GROUP_ORDER_NOT_FOUND', 'Group order not found.');
  if (row.host_user_id !== hostUserId) {
    throw new AppError(403, 'HOST_ONLY', 'Only the group order host can preview or place the order.');
  }
  if (row.status !== 'OPEN') {
    throw new AppError(409, 'GROUP_ORDER_CLOSED', 'This group order has already been placed.');
  }

  const group = await getGroupOrder(shareCode, hostUserId);
  if (group.items.length === 0) {
    throw new AppError(400, 'CART_EMPTY', 'Group order has no items yet.');
  }
  if (!group.restaurant.is_open) {
    throw new AppError(
      409,
      'RESTAURANT_CLOSED',
      `Restaurant "${group.restaurant.name}" is currently closed.`,
    );
  }

  const { profile } = await getUserWithProfile(hostUserId);
  const deliveryAddress = input.deliveryAddress?.trim() || profile.address;
  const requiresHighValue = group.total > HIGH_VALUE_THRESHOLD_INR;

  // Re-verify every item against its own owner + load prep_minutes
  const dishIds = [...new Set(group.items.map((i) => i.dish_id))];
  const dishRes = await pool.query<{
    id: string;
    veg_type: string;
    jain_friendly: boolean;
    allergens: string[];
    prep_minutes: number;
  }>(`SELECT id, veg_type, jain_friendly, allergens, prep_minutes FROM dishes WHERE id = ANY($1::text[])`, [
    dishIds,
  ]);
  const dishMap = new Map(dishRes.rows.map((d) => [d.id, d]));

  let maxPrep = 15;
  for (const item of group.items) {
    const dish = dishMap.get(item.dish_id);
    if (!dish) throw new AppError(404, 'DISH_NOT_FOUND', `Dish "${item.dish_id}" missing.`);
    if (dish.prep_minutes > maxPrep) maxPrep = dish.prep_minutes;
    const safety = evaluateDishSafety(dish, {
      diet: item.participant_diet,
      allergens: item.participant_allergens,
    });
    if (!safety.safe) {
      throw new AppError(
        422,
        'SAFETY_BLOCK',
        `Safety violation for ${item.participant_name}: ${safety.reasons.map((r) => r.message).join(' ')}`,
      );
    }
  }

  const warnings = group.allergen_conflicts.map((c) => c.warning);
  if (requiresHighValue) {
    warnings.push(
      `High-value group order: total Rs ${group.total} exceeds Rs ${HIGH_VALUE_THRESHOLD_INR} and requires explicit extra confirmation.`,
    );
  }

  const snapshot: GroupSnapshot = {
    group_order_id: group.id,
    share_code: group.share_code,
    restaurant_id: group.restaurant.id,
    items: group.items.map((i) => ({
      dish_id: i.dish_id,
      name: `${i.dish_name} (${i.participant_name})`,
      unit_price: i.unit_price,
      quantity: i.quantity,
      prep_minutes: dishMap.get(i.dish_id)?.prep_minutes ?? 15,
      participant_name: i.participant_name,
    })),
    subtotal: group.subtotal,
    delivery_fee: group.delivery_fee,
    total: group.total,
    max_prep_minutes: maxPrep,
    eta_minutes: group.eta_minutes,
    delivery_address: deliveryAddress,
    delivery_lat: profile.lat,
    delivery_lng: profile.lng,
  };

  const confRes = await pool.query<{ id: string; expires_at: Date }>(
    `
    INSERT INTO confirmations (
      user_id, restaurant_id, cart_snapshot, total_amount, requires_high_value_ack, expires_at
    )
    VALUES ($1, $2, $3::jsonb, $4, $5, NOW() + ($6::int * INTERVAL '1 minute'))
    RETURNING id, expires_at
    `,
    [
      hostUserId,
      group.restaurant.id,
      JSON.stringify(snapshot),
      group.total,
      requiresHighValue,
      CONFIRMATION_TTL_MINUTES,
    ],
  );

  return {
    confirmation_id: confRes.rows[0]!.id,
    expires_at: new Date(confRes.rows[0]!.expires_at).toISOString(),
    share_code: group.share_code,
    restaurant: {
      id: group.restaurant.id,
      name: group.restaurant.name,
      city: group.restaurant.city,
    },
    items: group.items,
    subtotal: group.subtotal,
    delivery_fee: group.delivery_fee,
    total: group.total,
    eta_minutes: group.eta_minutes,
    delivery_address: deliveryAddress,
    allergen_conflicts: group.allergen_conflicts,
    warnings,
    requires_extra_confirmation: requiresHighValue,
  };
}

export async function placeGroupOrder(
  hostUserId: string,
  shareCode: string,
  input: { confirmationId: string; highValueConfirmed?: boolean },
): Promise<OrderView> {
  const orderId = await withTransaction(async (client) => {
    const gRes = await client.query<{
      id: string;
      host_user_id: string;
      restaurant_id: string;
      status: string;
      is_open: boolean;
    }>(
      `
      SELECT g.id, g.host_user_id, g.restaurant_id, g.status, r.is_open
      FROM group_orders g
      JOIN restaurants r ON r.id = g.restaurant_id
      WHERE g.share_code = $1
      FOR UPDATE OF g
      `,
      [shareCode],
    );
    const group = gRes.rows[0];
    if (!group) throw new AppError(404, 'GROUP_ORDER_NOT_FOUND', 'Group order not found.');
    if (group.host_user_id !== hostUserId) {
      throw new AppError(403, 'HOST_ONLY', 'Only the group order host can place the order.');
    }
    if (group.status !== 'OPEN') {
      throw new AppError(409, 'GROUP_ORDER_CLOSED', 'Group order has already been placed.');
    }
    if (!group.is_open) {
      throw new AppError(409, 'RESTAURANT_CLOSED', 'Restaurant is currently closed.');
    }

    const confRes = await client.query<{
      id: string;
      user_id: string;
      cart_snapshot: GroupSnapshot;
      total_amount: number;
      requires_high_value_ack: boolean;
      expires_at: Date;
      used_at: Date | null;
    }>(`SELECT * FROM confirmations WHERE id = $1 FOR UPDATE`, [input.confirmationId]);
    const conf = confRes.rows[0];
    if (!conf || conf.user_id !== hostUserId || conf.cart_snapshot.group_order_id !== group.id) {
      throw new AppError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation not found for this group order.');
    }
    if (conf.used_at !== null) {
      throw new AppError(409, 'CONFIRMATION_ALREADY_USED', 'Confirmation already used.');
    }
    if (new Date(conf.expires_at).getTime() <= Date.now()) {
      throw new AppError(409, 'CONFIRMATION_EXPIRED', 'Confirmation expired. Preview again.');
    }
    if (conf.requires_high_value_ack && input.highValueConfirmed !== true) {
      throw new AppError(
        409,
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        `Group order total is Rs ${conf.total_amount} (> Rs ${HIGH_VALUE_THRESHOLD_INR}). Explicit confirmation is required.`,
      );
    }

    const snap = conf.cart_snapshot;
    const placedAt = new Date();
    const schedule = buildOrderSchedule(placedAt, snap.max_prep_minutes, snap.eta_minutes);

    const ordRes = await client.query<{ id: string }>(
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
        hostUserId,
        snap.restaurant_id,
        conf.id,
        snap.subtotal,
        snap.delivery_fee,
        snap.total,
        snap.eta_minutes,
        snap.delivery_address,
        snap.delivery_lat,
        snap.delivery_lng,
        schedule.placed_at,
        schedule.accepted_at,
        schedule.preparing_at,
        schedule.out_for_delivery_at,
        schedule.delivered_at,
      ],
    );
    const createdId = ordRes.rows[0]!.id;

    for (const item of snap.items) {
      await client.query(
        `
        INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity)
        VALUES ($1, $2, $3, $4, $5)
        `,
        [createdId, item.dish_id, item.name, item.unit_price, item.quantity],
      );
    }
    await client.query(
      `INSERT INTO order_events (order_id, status, occurred_at, note) VALUES ($1, 'PLACED', $2, 'Group order placed by host.')`,
      [createdId, schedule.placed_at],
    );
    await client.query(`UPDATE confirmations SET used_at = NOW() WHERE id = $1`, [conf.id]);
    await client.query(
      `UPDATE group_orders SET status = 'PLACED', order_id = $1, updated_at = NOW() WHERE id = $2`,
      [createdId, group.id],
    );

    return createdId;
  });

  return getOrderById(hostUserId, orderId);
}
