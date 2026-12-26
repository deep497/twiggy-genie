import { useState, type FormEvent } from 'react';
import { apiRequest } from '../api';
import { ALLERGENS, CITIES, type Diet, type Profile, type User } from '../types';

interface Props {
  token: string;
  user: User;
  profile: Profile;
  onClose: () => void;
  onSaved: (user: User, profile: Profile) => void;
}

export function ProfileModal({ token, user, profile, onClose, onSaved }: Props) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(profile.city);
  const [address, setAddress] = useState(profile.address);
  const [diet, setDiet] = useState<Diet>(profile.diet);
  const [allergens, setAllergens] = useState<string[]>(profile.allergens);
  const [budget, setBudget] = useState(String(profile.default_budget));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const updated = await apiRequest<{ user: User; profile: Profile }>('/api/profile', {
        method: 'PUT',
        token,
        body: {
          name,
          city,
          address,
          diet,
          allergens,
          defaultBudget: Number(budget) || 500,
        },
      });
      onSaved(updated.user, updated.profile);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Edit Profile & Safety Settings</h3>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert-error">{error}</div>}

        <form onSubmit={handleSave}>
          <div className="field">
            <label htmlFor="prof-name">Name</label>
            <input
              id="prof-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="prof-city">City</label>
              <select id="prof-city" value={city} onChange={(e) => setCity(e.target.value)}>
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="prof-budget">Default Budget (Rs)</label>
              <input
                id="prof-budget"
                type="number"
                min={50}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="prof-address">Delivery Address</label>
            <input
              id="prof-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="prof-diet">Dietary Preference</label>
            <select
              id="prof-diet"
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

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
