import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  apiRequest,
  type AuthSessionResponse,
  type RecommendationsResponse,
  streamChatTurn,
} from './api';
import { AuthScreen } from './components/AuthScreen';
import { GroupOrderPanel } from './components/GroupOrderPanel';
import { OrderTracker } from './components/OrderTracker';
import { ProfileModal } from './components/ProfileModal';
import { resolveSpeechLang, selectMatchingVoice } from './utils/speech';
import type {
  CartView,
  ChatMessage,
  OrderPreview,
  OrderView,
  Profile,
  ToolTraceEntry,
  User,
  UsualRecommendation,
  WeatherSuggestion,
} from './types';

const STORAGE_KEY = 'twiggy_genie_auth';

export function App() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? (JSON.parse(saved) as { token: string }).token : null;
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(!!token);

  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [activeOrder, setActiveOrder] = useState<OrderView | null>(null);
  const [usuals, setUsuals] = useState<UsualRecommendation[]>([]);
  const [weatherSuggestion, setWeatherSuggestion] = useState<WeatherSuggestion | null>(null);
  const [mealPeriod, setMealPeriod] = useState<string>('Today');
  const [sidebarTab, setSidebarTab] = useState<'cart' | 'orders'>('cart');
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [groupShareCode, setGroupShareCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('group');
  });
  const [showGroupModal, setShowGroupModal] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    return Boolean(params.get('group'));
  });
  const [voiceOut, setVoiceOut] = useState(false);
  const [listening, setListening] = useState(false);

  const hasSpeechRecognition =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition,
    );
  const hasSpeechSynthesis =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const loadWorkspaceData = useCallback(async (authToken: string) => {
    const [profRes, cartRes, ordersRes, recRes] = await Promise.all([
      apiRequest<{ user: User; profile: Profile }>('/api/profile', { token: authToken }),
      apiRequest<CartView>('/api/cart', { token: authToken }),
      apiRequest<{ orders: OrderView[] }>('/api/orders', { token: authToken }),
      apiRequest<RecommendationsResponse>('/api/recommendations', { token: authToken }),
    ]);
    setUser(profRes.user);
    setProfile(profRes.profile);
    setCart(cartRes);
    setOrders(ordersRes.orders);
    if (ordersRes.orders.length > 0) {
      setActiveOrder((prev) => {
        if (!prev) return ordersRes.orders[0]!;
        return ordersRes.orders.find((o) => o.id === prev.id) ?? ordersRes.orders[0]!;
      });
    }
    setUsuals(recRes.usuals);
    setMealPeriod(recRes.meal_period);
    setWeatherSuggestion(recRes.weather ?? null);
  }, []);

  useEffect(() => {
    if (!token) {
      setAuthChecking(false);
      return;
    }
    let cancelled = false;
    loadWorkspaceData(token)
      .catch(() => {
        if (!cancelled) {
          localStorage.removeItem(STORAGE_KEY);
          setToken(null);
          setUser(null);
          setProfile(null);
        }
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, loadWorkspaceData]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleAuthenticated = (session: AuthSessionResponse) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: session.token }));
    setToken(session.token);
    setUser(session.user);
    setProfile(session.profile);
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        content: `Hi ${session.user.name}! I'm Twiggy Genie. Tell me what you're craving in ${session.profile.city} (English or Hinglish), and I'll keep everything strictly ${session.profile.diet}${
          session.profile.allergens.length > 0
            ? ` and free of ${session.profile.allergens.join(', ')}`
            : ''
        }.`,
      },
    ]);
  };

  const handleLogout = () => {
    localStorage.removeItem(STORAGE_KEY);
    setToken(null);
    setUser(null);
    setProfile(null);
    setMessages([]);
    setSessionId(undefined);
    setCart(null);
    setOrders([]);
    setActiveOrder(null);
  };

  const sendMessage = async (textToSend: string) => {
    if (!token || !textToSend.trim() || sending) return;
    const trimmed = textToSend.trim();
    setInputText('');
    setChatError(null);
    setSending(true);

    const userMsgId = `u-${Date.now()}`;
    const assistantMsgId = `a-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content: trimmed },
      { id: assistantMsgId, role: 'assistant', content: '', toolTrace: [] },
    ]);

    try {
      await streamChatTurn(
        token,
        { sessionId, message: trimmed },
        {
          onToken: (tok) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: m.content + tok } : m,
              ),
            );
          },
          onToolStart: (entry: ToolTraceEntry) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, toolTrace: [...(m.toolTrace ?? []), entry] }
                  : m,
              ),
            );
          },
          onToolResult: (entry: ToolTraceEntry) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      toolTrace: (m.toolTrace ?? []).map((t) =>
                        t.id === entry.id ? { ...t, ...entry, pending: false } : t,
                      ),
                    }
                  : m,
              ),
            );
          },
          onCart: (nextCart) => {
            setCart(nextCart);
          },
          onPreview: (prevCard: OrderPreview) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, preview: prevCard } : m,
              ),
            );
          },
          onOrder: (newOrder: OrderView) => {
            setActiveOrder(newOrder);
            setOrders((prev) => [newOrder, ...prev.filter((o) => o.id !== newOrder.id)]);
            setSidebarTab('orders');
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, orderData: newOrder } : m,
              ),
            );
          },
          onDone: (doneData) => {
            setSessionId(doneData.sessionId);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: doneData.reply || m.content,
                      toolTrace:
                        doneData.toolTrace.length > 0 ? doneData.toolTrace : m.toolTrace,
                      preview: doneData.preview ?? m.preview,
                      orderData: doneData.order ?? m.orderData,
                    }
                  : m,
              ),
            );
            if (doneData.cart) setCart(doneData.cart);
            if (voiceOut && 'speechSynthesis' in window && doneData.reply) {
              const targetLang = resolveSpeechLang(doneData.reply, doneData.replyLanguage);
              const utter = new SpeechSynthesisUtterance(doneData.reply);
              utter.lang = targetLang;
              const matchedVoice = selectMatchingVoice(
                window.speechSynthesis.getVoices(),
                targetLang,
              );
              if (matchedVoice) {
                utter.voice = matchedVoice;
              }
              window.speechSynthesis.cancel();
              window.speechSynthesis.speak(utter);
            }
          },
          onError: (errMsg) => {
            setChatError(errMsg);
          },
        },
      );
      // Refresh usuals/cart after turn
      if (token) {
        void apiRequest<CartView>('/api/cart', { token }).then(setCart).catch(() => undefined);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send message.';
      setChatError(msg);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId && !m.content
            ? { ...m, content: `Sorry, something went wrong: ${msg}` }
            : m,
        ),
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(inputText);
  };

  const handleVoiceIn = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => unknown })
        .webkitSpeechRecognition;
    if (!SpeechRec) {
      setChatError('Voice recognition is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec() as {
      lang: string;
      start: () => void;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
    };
    rec.lang = 'en-IN';
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) setInputText(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const handleCartQty = async (dishId: string, quantity: number) => {
    if (!token) return;
    try {
      const next = await apiRequest<CartView>(`/api/cart/items/${dishId}`, {
        method: 'PATCH',
        token,
        body: { quantity },
      });
      setCart(next);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to update cart.');
    }
  };

  const handleClearCart = async () => {
    if (!token) return;
    try {
      const next = await apiRequest<CartView>('/api/cart', { method: 'DELETE', token });
      setCart(next);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to clear cart.');
    }
  };

  const handleOrderUpdated = useCallback((updated: OrderView) => {
    setActiveOrder(updated);
    setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    if (updated.status === 'DELIVERED' && token) {
      void apiRequest<RecommendationsResponse>('/api/recommendations', { token })
        .then((r) => setUsuals(r.usuals))
        .catch(() => undefined);
    }
  }, [token]);

  if (authChecking) {
    return (
      <div className="auth-page">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          Loading Twiggy Genie...
        </div>
      </div>
    );
  }

  if (!token || !user || !profile) {
    return (
      <>
        <AuthScreen onAuthenticated={handleAuthenticated} />
        {showGroupModal && (
          <GroupOrderPanel
            token={null}
            initialShareCode={groupShareCode ?? undefined}
            onClose={() => setShowGroupModal(false)}
          />
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="auth-logo" style={{ width: 32, height: 32, fontSize: '0.95rem' }}>
            T
          </div>
          <strong>Twiggy Genie</strong>
          <div className="topbar-meta">
            <span className="badge badge-accent">{profile.city}</span>
            <span className="badge badge-green">{profile.diet}</span>
            <span className="badge">Budget Rs {profile.default_budget}</span>
            {profile.allergens.map((a) => (
              <span key={a} className="badge badge-red">
                No {a}
              </span>
            ))}
          </div>
        </div>
        <div className="topbar-actions">
          {hasSpeechSynthesis && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setVoiceOut((v) => !v)}
            >
              Voice Out: {voiceOut ? 'On' : 'Off'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setGroupShareCode(null);
              setShowGroupModal(true);
            }}
          >
            Group Order
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowProfileModal(true)}
          >
            Profile
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setSessionId(undefined);
              setMessages([]);
            }}
          >
            New Chat
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleLogout}>
            Log Out
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="panel">
          <div className="panel-header">
            <h2>Chat with Genie ({mealPeriod})</h2>
            <span style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
              Powered by /mcp tools
            </span>
          </div>

          <div className="usuals-bar">
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--muted)' }}>
              Quick picks:
            </span>
            {weatherSuggestion && (
              <button
                type="button"
                className="chip selected"
                disabled={sending}
                onClick={() => void sendMessage(weatherSuggestion.suggested_prompt)}
                title={weatherSuggestion.suggestion_text}
              >
                {weatherSuggestion.temp_c !== null
                  ? `${weatherSuggestion.temp_c}°C ${weatherSuggestion.condition}`
                  : weatherSuggestion.meal_period}
                : {weatherSuggestion.meal_period} Pick
              </button>
            )}
            {usuals.length > 0 ? (
              usuals.map((u) => (
                <button
                  key={u.dish_id}
                  type="button"
                  className="chip"
                  disabled={sending}
                  onClick={() => void sendMessage(u.prompt_label)}
                >
                  Your usual: {u.dish_name} from {u.restaurant_name} (Rs {u.price})
                </button>
              ))
            ) : (
              <>
                <button
                  type="button"
                  className="chip"
                  disabled={sending}
                  onClick={() =>
                    void sendMessage(
                      `Find something popular under Rs ${profile.default_budget} in ${profile.city}`,
                    )
                  }
                >
                  Popular under Rs {profile.default_budget}
                </button>
                <button
                  type="button"
                  className="chip"
                  disabled={sending}
                  onClick={() =>
                    void sendMessage(
                      `Order something spicy under Rs ${profile.default_budget} arriving in 30 minutes`,
                    )
                  }
                >
                  Spicy in 30 mins
                </button>
              </>
            )}
          </div>

          <div className="messages-scroll">
            {messages.length === 0 && (
              <div style={{ color: 'var(--muted)', fontSize: '0.9rem' }}>
                Ask Genie to search restaurants, build a cart, edit quantities or spice levels, and preview before ordering.
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                <div className="msg-bubble">
                  {m.content || (m.role === 'assistant' && sending ? 'Thinking...' : '')}
                </div>

                {m.toolTrace && m.toolTrace.length > 0 && (
                  <details className="tool-trace">
                    <summary>
                      Tool Trace ({m.toolTrace.length} call{m.toolTrace.length > 1 ? 's' : ''})
                    </summary>
                    {m.toolTrace.map((t) => (
                      <div key={t.id} className="tool-row">
                        <div className="tool-row-head">
                          <strong>{t.name}</strong>
                          <span
                            className={`badge ${
                              t.pending
                                ? 'badge-amber'
                                : t.ok
                                  ? 'badge-green'
                                  : 'badge-red'
                            }`}
                          >
                            {t.pending ? 'Running...' : t.ok ? 'OK' : 'Blocked'}
                          </span>
                        </div>
                        <div className="tool-args">args: {JSON.stringify(t.args)}</div>
                        {t.summary && (
                          <div style={{ marginTop: 2, color: 'var(--text)' }}>{t.summary}</div>
                        )}
                      </div>
                    ))}
                  </details>
                )}

                {m.preview && (
                  <div className="preview-card">
                    <h4>Order Preview — {m.preview.restaurant.name}</h4>
                    {m.preview.items.map((item) => (
                      <div key={item.dish_id} className="preview-line">
                        <span>
                          {item.quantity}x {item.name}
                        </span>
                        <span>Rs {item.line_total}</span>
                      </div>
                    ))}
                    <div className="preview-line">
                      <span>Delivery Fee</span>
                      <span>Rs {m.preview.delivery_fee}</span>
                    </div>
                    <div className="preview-line preview-total">
                      <span>Total (ETA {m.preview.eta_minutes} mins)</span>
                      <span>Rs {m.preview.total}</span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: 4 }}>
                      Deliver to: {m.preview.delivery_address}
                    </div>
                    {m.preview.warnings.map((w, idx) => (
                      <div key={idx} className="alert-warn">
                        {w}
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={sending}
                        onClick={() => void sendMessage('Yes')}
                      >
                        {m.preview.requires_extra_confirmation
                          ? 'Confirm (High Value)'
                          : 'Confirm & Place Order'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>

          {chatError && (
            <div className="alert-error" style={{ margin: '0 12px 8px' }}>
              {chatError}
            </div>
          )}

          <form className="composer" onSubmit={handleSubmit}>
            {hasSpeechRecognition && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleVoiceIn}
                disabled={sending}
                title="Voice input"
              >
                {listening ? 'Listening...' : 'Mic'}
              </button>
            )}
            <input
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="e.g. Order something spicy under 300 in 30 mins (or Hinglish: do kar do)"
              disabled={sending}
            />
            <button type="submit" className="btn btn-primary" disabled={sending || !inputText.trim()}>
              {sending ? 'Sending...' : 'Send'}
            </button>
          </form>
        </section>

        <aside className="panel">
          <div className="panel-header">
            <div className="tabs" style={{ margin: 0, width: '100%' }}>
              <button
                type="button"
                className={`tab-btn ${sidebarTab === 'cart' ? 'active' : ''}`}
                onClick={() => setSidebarTab('cart')}
              >
                Cart ({cart?.item_count ?? 0})
              </button>
              <button
                type="button"
                className={`tab-btn ${sidebarTab === 'orders' ? 'active' : ''}`}
                onClick={() => setSidebarTab('orders')}
              >
                Orders ({orders.length})
              </button>
            </div>
          </div>

          <div className="sidebar-scroll">
            {sidebarTab === 'cart' ? (
              <>
                <div className="card-box">
                  <h3>Live Cart</h3>
                  {!cart || cart.items.length === 0 ? (
                    <div style={{ fontSize: '0.86rem', color: 'var(--muted)' }}>
                      Your cart is empty. Ask Genie to add dishes!
                    </div>
                  ) : (
                    <>
                      <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: 6 }}>
                        {cart.restaurant?.name} ({cart.restaurant?.cuisine})
                      </div>
                      {cart.items.map((item) => (
                        <div key={item.dish_id} className="cart-item-row">
                          <div>
                            <div style={{ fontWeight: 600 }}>{item.name}</div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>
                              Rs {item.unit_price} each
                            </div>
                          </div>
                          <div className="qty-controls">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void handleCartQty(item.dish_id, item.quantity - 1)}
                            >
                              -
                            </button>
                            <span>{item.quantity}</span>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void handleCartQty(item.dish_id, item.quantity + 1)}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))}

                      <div style={{ marginTop: 10, fontSize: '0.86rem' }}>
                        <div className="preview-line">
                          <span>Subtotal</span>
                          <span>Rs {cart.subtotal}</span>
                        </div>
                        <div className="preview-line">
                          <span>Delivery Fee</span>
                          <span>Rs {cart.delivery_fee}</span>
                        </div>
                        <div className="preview-line preview-total">
                          <span>Total ({cart.eta_minutes} mins ETA)</span>
                          <span>Rs {cart.total}</span>
                        </div>
                      </div>

                      {cart.budget_status.warning && (
                        <div className="alert-warn">{cart.budget_status.warning}</div>
                      )}

                      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ flex: 1 }}
                          disabled={sending}
                          onClick={() => void sendMessage('Preview my order')}
                        >
                          Preview Order
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleClearCart()}
                        >
                          Clear
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {activeOrder && (
                  <OrderTracker
                    token={token}
                    order={activeOrder}
                    onOrderUpdated={handleOrderUpdated}
                  />
                )}
              </>
            ) : (
              <>
                {activeOrder && (
                  <OrderTracker
                    token={token}
                    order={activeOrder}
                    onOrderUpdated={handleOrderUpdated}
                  />
                )}
                <div className="card-box">
                  <h3>Order History</h3>
                  {orders.length === 0 ? (
                    <div style={{ fontSize: '0.86rem', color: 'var(--muted)' }}>
                      No past orders yet.
                    </div>
                  ) : (
                    orders.map((o) => (
                      <div
                        key={o.id}
                        className="cart-item-row"
                        style={{ cursor: 'pointer' }}
                        onClick={() => setActiveOrder(o)}
                      >
                        <div>
                          <div style={{ fontWeight: 600 }}>{o.restaurant_name}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                            {o.items.map((i) => `${i.quantity}x ${i.dish_name}`).join(', ')}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span className="badge">{o.status}</span>
                          <div style={{ fontSize: '0.78rem', marginTop: 2 }}>
                            Rs {o.total_amount}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
      </main>

      {showProfileModal && (
        <ProfileModal
          token={token}
          user={user}
          profile={profile}
          onClose={() => setShowProfileModal(false)}
          onSaved={(u, p) => {
            setUser(u);
            setProfile(p);
            void apiRequest<RecommendationsResponse>('/api/recommendations', { token })
              .then((r) => {
                setUsuals(r.usuals);
                setWeatherSuggestion(r.weather ?? null);
              })
              .catch(() => undefined);
          }}
        />
      )}

      {showGroupModal && (
        <GroupOrderPanel
          token={token}
          initialShareCode={groupShareCode ?? undefined}
          defaultRestaurantId={cart?.restaurant?.id}
          userCity={profile.city}
          defaultName={user.name}
          defaultDiet={profile.diet}
          defaultAllergens={profile.allergens}
          onClose={() => setShowGroupModal(false)}
          onOrderPlaced={(ord) => {
            setActiveOrder(ord);
            setOrders((prev) => [ord, ...prev.filter((o) => o.id !== ord.id)]);
            setSidebarTab('orders');
          }}
        />
      )}
    </div>
  );
}
