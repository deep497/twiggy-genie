export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderMilestones {
  placed_at: Date;
  accepted_at: Date;
  preparing_at: Date;
  out_for_delivery_at: Date;
  delivered_at: Date;
  cancelled_at: Date | null;
}

export interface OrderTimelineEvent {
  status: OrderStatus;
  occurred_at: string;
  note: string;
}

/**
 * Computes deterministic milestone timestamps from placement time and ETA.
 * Because status is derived solely from stored timestamps, order progression
 * survives server restarts and sleeping serverless/container instances.
 *
 * Schedule:
 * - PLACED:           T0
 * - ACCEPTED:         T0 + 15s
 * - PREPARING:        T0 + 45s
 * - OUT_FOR_DELIVERY: T0 + max(120s, round(prepMinutes * 60 * 0.6))
 * - DELIVERED:        T0 + max(180s, etaMinutes * 60)
 */
export function buildOrderSchedule(
  placedAt: Date,
  prepMinutes: number,
  etaMinutes: number,
): Omit<OrderMilestones, 'cancelled_at'> {
  const t0 = placedAt.getTime();
  const acceptedOffsetSec = 15;
  const preparingOffsetSec = 45;
  const outOffsetSec = Math.max(120, Math.round(prepMinutes * 60 * 0.6));
  const deliveredOffsetSec = Math.max(outOffsetSec + 60, etaMinutes * 60);

  return {
    placed_at: new Date(t0),
    accepted_at: new Date(t0 + acceptedOffsetSec * 1000),
    preparing_at: new Date(t0 + preparingOffsetSec * 1000),
    out_for_delivery_at: new Date(t0 + outOffsetSec * 1000),
    delivered_at: new Date(t0 + deliveredOffsetSec * 1000),
  };
}

/**
 * Computes current order status at `now` purely from stored milestone timestamps.
 */
export function computeOrderStatus(
  milestones: OrderMilestones,
  now: Date = new Date(),
): OrderStatus {
  if (milestones.cancelled_at) {
    return 'CANCELLED';
  }
  const t = now.getTime();
  if (t >= milestones.delivered_at.getTime()) return 'DELIVERED';
  if (t >= milestones.out_for_delivery_at.getTime()) return 'OUT_FOR_DELIVERY';
  if (t >= milestones.preparing_at.getTime()) return 'PREPARING';
  if (t >= milestones.accepted_at.getTime()) return 'ACCEPTED';
  return 'PLACED';
}

export function canCancelOrder(
  milestones: OrderMilestones,
  now: Date = new Date(),
): { allowed: boolean; currentStatus: OrderStatus; reason?: string } {
  const currentStatus = computeOrderStatus(milestones, now);
  if (currentStatus === 'CANCELLED') {
    return {
      allowed: false,
      currentStatus,
      reason: 'Order has already been cancelled.',
    };
  }
  if (currentStatus === 'OUT_FOR_DELIVERY' || currentStatus === 'DELIVERED') {
    return {
      allowed: false,
      currentStatus,
      reason: `Order cannot be cancelled once status is ${currentStatus} (cancellation is only allowed before OUT_FOR_DELIVERY).`,
    };
  }
  return { allowed: true, currentStatus };
}

/**
 * Builds the chronological list of reached events up to `now` from stored timestamps.
 */
export function computeReachedEvents(
  milestones: OrderMilestones,
  cancelReason: string | null = null,
  now: Date = new Date(),
): OrderTimelineEvent[] {
  const t = now.getTime();
  const stopAt = milestones.cancelled_at ? milestones.cancelled_at.getTime() : t;
  const effectiveNow = Math.min(t, stopAt);

  const events: OrderTimelineEvent[] = [
    {
      status: 'PLACED',
      occurred_at: milestones.placed_at.toISOString(),
      note: 'Order placed by customer.',
    },
  ];

  const candidates: Array<{ status: OrderStatus; at: Date; note: string }> = [
    {
      status: 'ACCEPTED',
      at: milestones.accepted_at,
      note: 'Restaurant accepted the order.',
    },
    {
      status: 'PREPARING',
      at: milestones.preparing_at,
      note: 'Kitchen started preparing your food.',
    },
    {
      status: 'OUT_FOR_DELIVERY',
      at: milestones.out_for_delivery_at,
      note: 'Delivery partner picked up your order.',
    },
    {
      status: 'DELIVERED',
      at: milestones.delivered_at,
      note: 'Order delivered.',
    },
  ];

  for (const item of candidates) {
    if (effectiveNow >= item.at.getTime()) {
      events.push({
        status: item.status,
        occurred_at: item.at.toISOString(),
        note: item.note,
      });
    }
  }

  if (milestones.cancelled_at) {
    events.push({
      status: 'CANCELLED',
      occurred_at: milestones.cancelled_at.toISOString(),
      note: cancelReason || 'Order cancelled by customer.',
    });
  }

  return events;
}
