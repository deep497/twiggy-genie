import {
  type Diet,
  evaluateDishSafety,
  normalizeAllergen,
  normalizeAllergenList,
  type DishSafetyResult,
} from '../domain/safety.js';

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export interface EffectiveConstraints {
  diet: Diet;
  allergens: string[];
  statedBudget: number | null;
  statedMaxEta: number | null;
}

const CHAT_ALLERGEN_PATTERNS: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:peanuts?|groundnuts?|moongphali)\b|\bpeanut[- ]free\b/i, canonical: 'peanut' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:tree\s*nuts?|nuts?|cashews?|almonds?|walnuts?|pistachios?|kaju|badam)\b|\bnut[- ]free\b/i, canonical: 'tree_nut' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:dairy|milk|lactose|cheese|butter|ghee|cream|curd)\b|\bdairy[- ]free\b|\blactose[- ]free\b/i, canonical: 'dairy' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:gluten|wheat|maida)\b|\bgluten[- ]free\b/i, canonical: 'gluten' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:soy|soya|soybeans?|tofu)\b|\bsoy[- ]free\b/i, canonical: 'soy' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:eggs?|anda)\b|\begg[- ]?free\b|\beggless\b/i, canonical: 'egg' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+from|bina)\s+(?:shellfish|prawns?|shrimps?|crabs?|lobsters?|seafood)\b|\bshellfish[- ]free\b/i, canonical: 'shellfish' },
];

/**
 * Extracts dietary, allergen, budget, and ETA constraints from user chat messages
 * and merges them strictly monotonically with the user's profile:
 * chat can ONLY make safety stricter than the profile, never looser.
 */
export function computeEffectiveConstraints(
  profile: { diet: Diet; allergens: string[]; default_budget: number },
  userMessages: string[],
): EffectiveConstraints {
  let strictestDiet: Diet = profile.diet;
  const allergenSet = new Set<string>(normalizeAllergenList(profile.allergens));
  let statedBudget: number | null = null;
  let statedMaxEta: number | null = null;

  for (const msg of userMessages) {
    // Only tighten diet (never loosen e.g. from jain->veg or veg->nonveg)
    if (/\bjain\b/i.test(msg)) {
      if (DIET_STRICTNESS.jain > DIET_STRICTNESS[strictestDiet]) {
        strictestDiet = 'jain';
      }
    } else if (/\b(?:vegetarian|pure\s*veg|shakahari|i\s*am\s*veg|i'?m\s*veg)\b/i.test(msg)) {
      if (DIET_STRICTNESS.veg > DIET_STRICTNESS[strictestDiet]) {
        strictestDiet = 'veg';
      }
    } else if (/\beggetarian\b/i.test(msg)) {
      if (DIET_STRICTNESS.eggetarian > DIET_STRICTNESS[strictestDiet]) {
        strictestDiet = 'eggetarian';
      }
    }

    for (const rule of CHAT_ALLERGEN_PATTERNS) {
      if (rule.pattern.test(msg)) {
        allergenSet.add(normalizeAllergen(rule.canonical));
      }
    }

    // Extract latest stated budget ("under 300", "under Rs 150", "300 ke andar", "300 tak")
    const budgetMatch =
      msg.match(
        /\b(?:under|below|within|max|budget(?:\s+of)?|less\s+than)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})\b/i,
      ) ??
      msg.match(/\b(?:rs\.?|inr|₹)?\s*(\d{2,5})\s*(?:ke\s+andar|tak|se\s+kam)\b/i);
    if (budgetMatch?.[1]) {
      const val = Number(budgetMatch[1]);
      if (Number.isFinite(val) && val > 0) {
        statedBudget = val;
      }
    }

    // Extract latest stated ETA ("in 30 minutes", "30 min mein", "under 30 min")
    const etaMatch =
      msg.match(
        /\b(?:in|within|under|arrives?\s+in)\s*(\d{1,3})\s*(?:minutes?|mins?)\b/i,
      ) ?? msg.match(/\b(\d{1,3})\s*(?:minutes?|mins?)\s*(?:mein|me|ke\s+andar)\b/i);
    if (etaMatch?.[1]) {
      const val = Number(etaMatch[1]);
      if (Number.isFinite(val) && val > 0) {
        statedMaxEta = val;
      }
    }
  }

  return {
    diet: strictestDiet,
    allergens: [...allergenSet].sort(),
    statedBudget,
    statedMaxEta,
  };
}

export interface CachedDishInfo {
  id: string;
  name: string;
  veg_type?: string;
  jain_friendly?: boolean;
  allergens?: string[];
  price?: number;
  eta_minutes?: number;
}

export function checkChatSafetyForDish(
  dish: CachedDishInfo,
  constraints: EffectiveConstraints,
): DishSafetyResult {
  return evaluateDishSafety(
    {
      id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: dish.allergens,
    },
    {
      diet: constraints.diet,
      allergens: constraints.allergens,
    },
  );
}
