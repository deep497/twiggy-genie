import { useState, type FormEvent } from 'react';
import { apiRequest, type AuthSessionResponse } from '../api';
import { ALLERGENS, CITIES, type Diet } from '../types';

interface Props {
  onAuthenticated: (session: AuthSessionResponse) => void;
}

export function AuthScreen({ onAuthenticated }: Props) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState<string>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState('500');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await apiRequest<AuthSessionResponse>('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        onAuthenticated(res);
      } else {
        const res = await apiRequest<AuthSessionResponse>('/api/auth/signup', {
          method: 'POST',
          body: {
            email,
            password,
            name,
            city,
            address: address.trim() || undefined,
            diet,
            allergens,
            defaultBudget: Number(budget) || 500,
          },
        });
        onAuthenticated(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-logo">T</div>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.25rem' }}>Twiggy Genie</h1>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
              Safe AI food ordering across 6 cities
            </div>
          </div>
        </div>

        <div className="tabs">
          <button
            type="button"
            className={`tab-btn ${mode === 'signup' ? 'active' : ''}`}
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
          >
            Sign Up
          </button>
          <button
            type="button"
            className={`tab-btn ${mode === 'login' ? 'active' : ''}`}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Log In
          </button>
        </div>

        {error && <div className="alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          {mode === 'signup' && (
            <div className="field">
              <label htmlFor="auth-name">Name</label>
              <input
                id="auth-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Asha Rao"
                required
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="asha@example.com"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 6 characters"
              minLength={6}
              required
            />
          </div>

          {mode === 'signup' && (
            <>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="auth-city">City</label>
                  <select
                    id="auth-city"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="auth-budget">Default Budget (Rs)</label>
                  <input
                    id="auth-budget"
                    type="number"
                    min={50}
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="auth-address">Delivery Address</label>
                <input
                  id="auth-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Indiranagar 100ft Road"
                />
              </div>

              <div className="field">
                <label htmlFor="auth-diet">Dietary Preference</label>
                <select
                  id="auth-diet"
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as Diet)}
                >
                  <option value="veg">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-Veg</option>
                </select>
              </div>

              <div className="field">
                <label>Blocked Allergens</label>
                <div className="chip-grid">
                  {ALLERGENS.map((a) => (
                    <button
                      type="button"
                      key={a}
                      className={`chip ${allergens.includes(a) ? 'selected' : ''}`}
                      onClick={() => toggleAllergen(a)}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 8 }}
            disabled={loading}
          >
            {loading ? 'Please wait...' : mode === 'login' ? 'Log In' : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
