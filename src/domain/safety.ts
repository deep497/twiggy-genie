export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const CANONICAL_ALLERGENS = [
  'peanut',
  'tree_nut',
  'dairy',
  'gluten',
  'soy',
  'egg',
  'shellfish',
] as const;

export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];

export interface DishSafetySubject {
  id?: string;
  name?: string;
  veg_type: string | null | undefined;
  jain_friendly: boolean | null | undefined;
  allergens: string[] | null | undefined;
}

export interface UserSafetyProfile {
  diet: Diet | string | null | undefined;
  allergens: string[] | null | undefined;
}

export type SafetyBlockCode =
  | 'UNPROVEN_DISH_SAFETY'
  | 'UNPROVEN_USER_DIET'
  | 'DIET_VIOLATION'
  | 'ALLERGEN_CONFLICT';

export interface SafetyBlockReason {
  code: SafetyBlockCode;
  message: string;
  diet?: string;
  dishVegType?: string | null;
  allergen?: string;
}

export interface DishSafetyResult {
  safe: boolean;
  reasons: SafetyBlockReason[];
  normalizedDishAllergens: string[];
  normalizedUserAllergens: string[];
}

const ALLERGEN_SYNONYMS: Record<string, CanonicalAllergen> = {
  // peanut
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',
  mungfali: 'peanut',
  arachis: 'peanut',
  peanut_oil: 'peanut',
  peanut_butter: 'peanut',

  // tree_nut
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  badam: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  cashewnut: 'tree_nut',
  cashewnuts: 'tree_nut',
  kaju: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  akhrot: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
  pista: 'tree_nut',
  hazelnut: 'tree_nut',
  hazelnuts: 'tree_nut',
  pecan: 'tree_nut',
  pecans: 'tree_nut',
  macadamia: 'tree_nut',
  pine_nut: 'tree_nut',
  pine_nuts: 'tree_nut',

  // dairy
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  casein: 'dairy',
  whey: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  cream: 'dairy',
  curd: 'dairy',
  dahi: 'dairy',
  yogurt: 'dairy',
  yoghurt: 'dairy',
  malai: 'dairy',
  khoya: 'dairy',
  mawa: 'dairy',
  buttermilk: 'dairy',
  chaas: 'dairy',

  // gluten
  gluten: 'gluten',
  wheat: 'gluten',
  whole_wheat: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  barley: 'gluten',
  rye: 'gluten',
  semolina: 'gluten',
  rava: 'gluten',
  sooji: 'gluten',
  suji: 'gluten',
  seitan: 'gluten',

  // soy
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  soyabean: 'soy',
  soyabeans: 'soy',
  soy_sauce: 'soy',
  soysauce: 'soy',
  tofu: 'soy',
  edamame: 'soy',
  tempeh: 'soy',
  miso: 'soy',

  // egg
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  egg_white: 'egg',
  egg_yolk: 'egg',
  mayonnaise: 'egg',
  mayo: 'egg',

  // shellfish
  shellfish: 'shellfish',
  shell_fish: 'shellfish',
  crustacean: 'shellfish',
  crustaceans: 'shellfish',
  mollusc: 'shellfish',
  molluscs: 'shellfish',
  mollusk: 'shellfish',
  mollusks: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  shrimps: 'shellfish',
  jhinga: 'shellfish',
  crab: 'shellfish',
  crabs: 'shellfish',
  lobster: 'shellfish',
  lobsters: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  oyster: 'shellfish',
  oysters: 'shellfish',
  clam: 'shellfish',
  clams: 'shellfish',
  scallop: 'shellfish',
  scallops: 'shellfish',
  squid: 'shellfish',
  calamari: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const token = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/^_+|_+$/g, '');

  if (!token) return '';
  if (ALLERGEN_SYNONYMS[token]) {
    return ALLERGEN_SYNONYMS[token];
  }
  if (token.endsWith('s') && token.length > 3) {
    const singular = token.slice(0, -1);
    if (ALLERGEN_SYNONYMS[singular]) {
      return ALLERGEN_SYNONYMS[singular];
    }
  }
  return token;
}

export function normalizeAllergenList(list: string[] | null | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const norm = normalizeAllergen(item);
    if (norm) seen.add(norm);
  }
  return [...seen];
}

export function isValidDiet(value: unknown): value is Diet {
  return typeof value === 'string' && (DIETS as readonly string[]).includes(value);
}

/**
 * Single authoritative safety evaluator used across restaurant search, menus,
 * cart mutations, order previews, and order placement.
 *
 * Fail-closed semantics:
 * - Unknown/missing user diet -> blocked.
 * - Missing/invalid dish veg_type or non-array allergens -> blocked.
 * - Missing jain_friendly boolean when diet === 'jain' -> blocked.
 * - Diet rules verified against Twiggy dataset:
 *   - jain: requires veg_type === 'veg' AND jain_friendly === true (and no 'egg' allergen)
 *   - veg: requires veg_type === 'veg' (and no 'egg' allergen)
 *   - eggetarian: allows veg_type === 'veg' or 'egg', blocks 'nonveg'
 *   - nonveg: allows 'veg', 'egg', and 'nonveg'
 * - Allergen rules apply after diet check for ALL diets (so an eggetarian with 'egg'
 *   in allergens is still blocked from dishes containing egg).
 */
export function evaluateDishSafety(
  dish: DishSafetySubject,
  profile: UserSafetyProfile,
): DishSafetyResult {
  const reasons: SafetyBlockReason[] = [];
  const normalizedUserAllergens = normalizeAllergenList(profile.allergens);

  if (!isValidDiet(profile.diet)) {
    reasons.push({
      code: 'UNPROVEN_USER_DIET',
      message: `Cannot verify dish safety: unknown or missing user diet "${String(profile.diet)}".`,
      diet: String(profile.diet),
    });
  }

  const validVegTypes = new Set(['veg', 'egg', 'nonveg']);
  if (!dish.veg_type || !validVegTypes.has(dish.veg_type)) {
    reasons.push({
      code: 'UNPROVEN_DISH_SAFETY',
      message: 'Dish dietary classification (veg_type) is missing or invalid.',
      dishVegType: dish.veg_type ?? null,
    });
  }

  if (!Array.isArray(dish.allergens)) {
    reasons.push({
      code: 'UNPROVEN_DISH_SAFETY',
      message: 'Dish allergen metadata is missing; blocked for safety.',
    });
  }

  const normalizedDishAllergens = normalizeAllergenList(dish.allergens);

  if (isValidDiet(profile.diet) && dish.veg_type && validVegTypes.has(dish.veg_type)) {
    const hasEggAllergen = normalizedDishAllergens.includes('egg');

    if (profile.diet === 'jain') {
      if (typeof dish.jain_friendly !== 'boolean') {
        reasons.push({
          code: 'UNPROVEN_DISH_SAFETY',
          message: 'Dish Jain compatibility cannot be proven.',
          diet: 'jain',
        });
      } else if (dish.veg_type !== 'veg' || !dish.jain_friendly || hasEggAllergen) {
        reasons.push({
          code: 'DIET_VIOLATION',
          message: `Dish is not Jain-friendly (veg_type=${dish.veg_type}, jain_friendly=${String(dish.jain_friendly)}).`,
          diet: 'jain',
          dishVegType: dish.veg_type,
        });
      }
    } else if (profile.diet === 'veg') {
      if (dish.veg_type !== 'veg' || hasEggAllergen) {
        reasons.push({
          code: 'DIET_VIOLATION',
          message: `Dish violates vegetarian diet (veg_type=${dish.veg_type}${hasEggAllergen ? ', contains egg' : ''}).`,
          diet: 'veg',
          dishVegType: dish.veg_type,
        });
      }
    } else if (profile.diet === 'eggetarian') {
      if (dish.veg_type !== 'veg' && dish.veg_type !== 'egg') {
        reasons.push({
          code: 'DIET_VIOLATION',
          message: `Dish violates eggetarian diet (veg_type=${dish.veg_type}).`,
          diet: 'eggetarian',
          dishVegType: dish.veg_type,
        });
      }
    }
  }

  if (Array.isArray(dish.allergens) && normalizedUserAllergens.length > 0) {
    const userSet = new Set(normalizedUserAllergens);
    for (const dishAllergen of normalizedDishAllergens) {
      if (userSet.has(dishAllergen)) {
        reasons.push({
          code: 'ALLERGEN_CONFLICT',
          message: `Dish contains blocked allergen "${dishAllergen}".`,
          allergen: dishAllergen,
        });
      }
    }
  }

  return {
    safe: reasons.length === 0,
    reasons,
    normalizedDishAllergens,
    normalizedUserAllergens,
  };
}
