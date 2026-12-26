import { useEffect, useState } from 'react';
import { apiRequest, subscribeOrderStream } from '../api';
import type { OrderView } from '../types';

const STAGES: Array<OrderView['status']> = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

interface Props {
  token: string;
  order: OrderView;
  onOrderUpdated: (order: OrderView) => void;
}

export function OrderTracker({ token, order, onOrderUpdated }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeOrderStream(token, order.id, (updated) => {
      onOrderUpdated(updated);
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, order.id]);

  const handleAdvance = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<OrderView>(`/api/orders/${order.id}/advance`, {
        method: 'POST',
        token,
      });
      onOrderUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to advance stage.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<OrderView>(`/api/orders/${order.id}/cancel`, {
        method: 'POST',
        token,
        body: { reason: 'Cancelled from web tracker' },
      });
      onOrderUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot cancel order.');
    } finally {
      setBusy(false);
    }
  };

  const currentIdx = STAGES.indexOf(order.status);
  const canCancel =
    order.status === 'PLACED' || order.status === 'ACCEPTED' || order.status === 'PREPARING';
  const isTerminal = order.status === 'DELIVERED' || order.status === 'CANCELLED';

  return (
    <div className="card-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <h3 style={{ margin: 0 }}>{order.restaurant_name}</h3>
        <span
          className={`badge ${
            order.status === 'DELIVERED'
              ? 'badge-green'
              : order.status === 'CANCELLED'
                ? 'badge-red'
                : 'badge-accent'
          }`}
        >
          {order.status}
        </span>
      </div>

      <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: 4 }}>
        Total: Rs {order.total_amount} · ETA {order.eta_minutes} mins · {order.delivery_address}
      </div>

      {error && (
        <div className="alert-error" style={{ marginTop: 8 }}>
          {error}
        </div>
      )}

      {order.status !== 'CANCELLED' && (
        <div className="stepper">
          {STAGES.map((stage, idx) => {
            const done = currentIdx > idx || order.status === 'DELIVERED';
            const active = currentIdx === idx && order.status !== 'DELIVERED';
            const ev = order.events.find((e) => e.status === stage);
            return (
              <div key={stage} className="step-row">
                <span className={`step-dot ${done ? 'done' : active ? 'active' : ''}`} />
                <span style={{ fontWeight: active || done ? 600 : 400 }}>{stage}</span>
                {ev && (
                  <span style={{ fontSize: '0.74rem', color: 'var(--muted)', marginLeft: 'auto' }}>
                    {new Date(ev.occurred_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {order.status === 'CANCELLED' && (
        <div className="alert-error" style={{ marginTop: 8 }}>
          Order cancelled{order.events.find((e) => e.status === 'CANCELLED')?.note ? `: ${order.events.find((e) => e.status === 'CANCELLED')?.note}` : '.'}
        </div>
      )}

      <div style={{ fontSize: '0.82rem', marginTop: 6 }}>
        {order.items.map((item) => (
          <div key={item.dish_id} style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>
              {item.quantity}x {item.dish_name}
            </span>
            <span>Rs {item.line_total}</span>
          </div>
        ))}
      </div>

      {!isTerminal && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ flex: 1 }}
            disabled={busy}
            onClick={handleAdvance}
          >
            Simulate Next Stage
          </button>
          {canCancel && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={handleCancel}
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}
