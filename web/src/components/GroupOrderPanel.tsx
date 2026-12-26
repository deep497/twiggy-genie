import { useEffect, useState } from 'react';
import { apiRequest } from '../api';
import {
  ALLERGENS,
  type Diet,
  type GroupOrderView,
  type OrderView,
} from '../types';

interface GroupMenuDish {
  id: string;
  name: string;
  veg_type: string;
  price: number;
  spice_level: number;
  allergens: string[];
  safe: boolean;
  safety_reasons: Array<{ message: string }>;
}

interface Props {
  token: string | null;
  initialShareCode?: string;
  defaultRestaurantId?: string;
  userCity?: string;
  defaultName?: string;
  defaultDiet?: Diet;
  defaultAllergens?: string[];
  onClose: () => void;
  onOrderPlaced?: (order: OrderView) => void;
}

export function GroupOrderPanel({
  token,
  initialShareCode,
  defaultRestaurantId,
  userCity,
  defaultName,
  defaultDiet,
  defaultAllergens,
  onClose,
  onOrderPlaced,
}: Props) {
  const [shareCode, setShareCode] = useState(initialShareCode ?? '');
  const [group, setGroup] = useState<GroupOrderView | null>(null);
  const [openRestaurants, setOpenRestaurants] = useState<
    Array<{ id: string; name: string; cuisine: string }>
  >([]);
  const [selectedRestId, setSelectedRestId] = useState(defaultRestaurantId ?? '');

  const [participantName, setParticipantName] = useState(defaultName ?? '');
  const [diet, setDiet] = useState<Diet>(defaultDiet ?? 'veg');
  const [allergens, setAllergens] = useState<string[]>(defaultAllergens ?? []);
  const [menuDishes, setMenuDishes] = useState<GroupMenuDish[]>([]);

  const [previewConfId, setPreviewConfId] = useState<string | null>(null);
  const [previewHighValue, setPreviewHighValue] = useState(false);
  const [highValueAck, setHighValueAck] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadGroup = async (code: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<GroupOrderView>(
        `/api/group-orders/${encodeURIComponent(code)}`,
        { token },
      );
      setGroup(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load group order.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialShareCode) {
      void loadGroup(initialShareCode);
    } else if (token) {
      void apiRequest<{
        restaurants: Array<{ id: string; name: string; cuisine: string }>;
      }>(`/api/restaurants?city=${encodeURIComponent(userCity ?? 'Bengaluru')}&limit=20`, {
        token,
      })
        .then((res) => {
          setOpenRestaurants(res.restaurants);
          if (!selectedRestId && res.restaurants[0]) {
            setSelectedRestId(res.restaurants[0].id);
          }
        })
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialShareCode]);

  useEffect(() => {
    if (!group) return;
    const qs = new URLSearchParams({
      diet,
      allergens: allergens.join(','),
    });
    void apiRequest<{ dishes: GroupMenuDish[] }>(
      `/api/group-orders/${encodeURIComponent(group.share_code)}/menu?${qs.toString()}`,
    )
      .then((res) => setMenuDishes(res.dishes))
      .catch(() => undefined);
  }, [group, diet, allergens]);

  const handleCreateGroup = async () => {
    if (!token || !selectedRestId) return;
    setLoading(true);
    setError(null);
    try {
      const created = await apiRequest<GroupOrderView>('/api/group-orders', {
        method: 'POST',
        token,
        body: { restaurantId: selectedRestId },
      });
      setGroup(created);
      setShareCode(created.share_code);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group order.');
    } finally {
      setLoading(false);
    }
  };

  const handleJoinCode = () => {
    if (!shareCode.trim()) return;
    void loadGroup(shareCode.trim());
  };

  const handleAddItem = async (dishId: string) => {
    if (!group) return;
    if (!participantName.trim()) {
      setError('Enter your name before adding items.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const updated = await apiRequest<GroupOrderView>(
        `/api/group-orders/${encodeURIComponent(group.share_code)}/items`,
        {
          method: 'POST',
          token,
          body: {
            participantName: participantName.trim(),
            diet,
            allergens,
            dishId,
            quantity: 1,
          },
        },
      );
      setGroup(updated);
      setPreviewConfId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add item.');
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!group) return;
    setLoading(true);
    try {
      const updated = await apiRequest<GroupOrderView>(
        `/api/group-orders/${encodeURIComponent(group.share_code)}/items/${itemId}`,
        { method: 'DELETE', token },
      );
      setGroup(updated);
      setPreviewConfId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove item.');
    } finally {
      setLoading(false);
    }
  };

  const handlePreviewGroup = async () => {
    if (!group || !token) return;
    setLoading(true);
    setError(null);
    try {
      const prev = await apiRequest<{
        confirmation_id: string;
        requires_extra_confirmation: boolean;
      }>(`/api/group-orders/${encodeURIComponent(group.share_code)}/preview`, {
        method: 'POST',
        token,
        body: {},
      });
      setPreviewConfId(prev.confirmation_id);
      setPreviewHighValue(prev.requires_extra_confirmation);
      setHighValueAck(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not preview group order.');
    } finally {
      setLoading(false);
    }
  };

  const handlePlaceGroup = async () => {
    if (!group || !token || !previewConfId) return;
    if (previewHighValue && !highValueAck) {
      setHighValueAck(true);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const order = await apiRequest<OrderView>(
        `/api/group-orders/${encodeURIComponent(group.share_code)}/place`,
        {
          method: 'POST',
          token,
          body: {
            confirmationId: previewConfId,
            highValueConfirmed: previewHighValue ? highValueAck : undefined,
          },
        },
      );
      onOrderPlaced?.(order);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not place group order.');
    } finally {
      setLoading(false);
    }
  };

  const shareUrl = group ? `${window.location.origin}/?group=${group.share_code}` : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 680 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <h3 style={{ margin: 0 }}>Group Order (Shared Link)</h3>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert-error">{error}</div>}

        {!group ? (
          <div>
            {token && (
              <div className="card-box" style={{ marginBottom: 12 }}>
                <h4>Host a New Group Order</h4>
                <div className="field">
                  <label htmlFor="grp-rest">Restaurant ({userCity ?? 'Bengaluru'})</label>
                  <select
                    id="grp-rest"
                    value={selectedRestId}
                    onChange={(e) => setSelectedRestId(e.target.value)}
                  >
                    {openRestaurants.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.cuisine})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={loading || !selectedRestId}
                  onClick={handleCreateGroup}
                >
                  Create Shareable Group Link
                </button>
              </div>
            )}

            <div className="card-box">
              <h4>Join Existing Group Order</h4>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  value={shareCode}
                  onChange={(e) => setShareCode(e.target.value)}
                  placeholder="Enter share code"
                  style={{
                    flex: 1,
                    padding: '8px 10px',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={loading || !shareCode.trim()}
                  onClick={handleJoinCode}
                >
                  Join
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div>
            <div className="card-box" style={{ marginBottom: 12 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <strong>{group.restaurant.name}</strong> ({group.restaurant.cuisine}) · Host:{' '}
                  {group.host_name}
                </div>
                <span className="badge badge-accent">{group.status}</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'center',
                  marginTop: 8,
                  fontSize: '0.82rem',
                }}
              >
                <input
                  readOnly
                  value={shareUrl}
                  style={{
                    flex: 1,
                    padding: '6px 8px',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    fontSize: '0.8rem',
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(shareUrl);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                >
                  {copied ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>

            {group.allergen_conflicts.length > 0 && (
              <div className="alert-warn" style={{ marginBottom: 12 }}>
                <strong>Allergen Conflicts Across Group:</strong>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {group.allergen_conflicts.map((c, idx) => (
                    <li key={idx}>{c.warning}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="card-box" style={{ marginBottom: 12 }}>
              <h4 style={{ margin: '0 0 8px' }}>
                Group Cart ({group.items.length} items · Total Rs {group.total})
              </h4>
              {group.items.length === 0 ? (
                <div style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
                  No items yet. Add your dish below!
                </div>
              ) : (
                group.items.map((item) => (
                  <div key={item.id} className="cart-item-row">
                    <div>
                      <strong>
                        {item.quantity}x {item.dish_name}
                      </strong>{' '}
                      <span className="badge">{item.participant_name}</span>{' '}
                      <span className="badge badge-green">{item.participant_diet}</span>
                      {item.participant_allergens.length > 0 && (
                        <span className="badge badge-red">
                          No {item.participant_allergens.join(', ')}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>Rs {item.line_total}</span>
                      {group.status === 'OPEN' && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleRemoveItem(item.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}

              {group.status === 'OPEN' && (
                <div style={{ marginTop: 10 }}>
                  {group.is_host ? (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {!previewConfId ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={loading || group.items.length === 0}
                          onClick={handlePreviewGroup}
                        >
                          Preview Group Order (Host)
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={loading}
                          onClick={handlePlaceGroup}
                        >
                          {previewHighValue && !highValueAck
                            ? `Total Rs ${group.total} > Rs 2,000 — Click Again to Confirm`
                            : `Confirm & Place Group Order (Rs ${group.total})`}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                      Only the host ({group.host_name}) can preview and place this group order.
                    </div>
                  )}
                </div>
              )}
            </div>

            {group.status === 'OPEN' && (
              <div className="card-box">
                <h4 style={{ margin: '0 0 8px' }}>Add Your Dish (Checked Against Your Profile)</h4>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="grp-name">Your Name</label>
                    <input
                      id="grp-name"
                      value={participantName}
                      onChange={(e) => setParticipantName(e.target.value)}
                      placeholder="Rohan"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="grp-diet">Your Diet</label>
                    <select
                      id="grp-diet"
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as Diet)}
                    >
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-Veg</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>Your Allergens</label>
                  <div className="chip-grid">
                    {ALLERGENS.map((a) => (
                      <button
                        type="button"
                        key={a}
                        className={`chip ${allergens.includes(a) ? 'selected' : ''}`}
                        onClick={() =>
                          setAllergens((prev) =>
                            prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
                          )
                        }
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                  {menuDishes.map((d) => (
                    <div key={d.id} className="cart-item-row">
                      <div>
                        <div style={{ fontWeight: 600 }}>
                          {d.name} · Rs {d.price}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                          {d.veg_type} · spice {d.spice_level}/5
                          {d.allergens.length > 0 ? ` · contains: ${d.allergens.join(', ')}` : ''}
                        </div>
                        {!d.safe && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--red)' }}>
                            Blocked: {d.safety_reasons.map((r) => r.message).join(' ')}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={!d.safe || loading}
                        onClick={() => void handleAddItem(d.id)}
                      >
                        {d.safe ? 'Add' : 'Blocked'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
