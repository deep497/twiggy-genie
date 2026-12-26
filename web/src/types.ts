export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export const ALLERGENS = [
  'peanut',
  'tree_nut',
  'dairy',
  'gluten',
  'soy',
  'egg',
  'shellfish',
] as const;

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Profile {
  user_id: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  default_budget: number;
}

export interface CartItem {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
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
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  budget_status: {
    default_budget: number;
    within_budget: boolean;
    over_budget_by: number;
    warning: string | null;
  };
  requires_high_value_confirmation: boolean;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
  };
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  delivery_address: string;
  warnings: string[];
  requires_extra_confirmation: boolean;
}

export interface OrderEvent {
  status: string;
  occurred_at: string;
  note: string;
}

export interface OrderView {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  subtotal_amount: number;
  delivery_fee: number;
  total_amount: number;
  eta_minutes: number;
  delivery_address: string;
  placed_at: string;
  items: Array<{
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  events: OrderEvent[];
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  durationMs?: number;
  pending?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTrace?: ToolTraceEntry[];
  preview?: OrderPreview | null;
  orderData?: OrderView | null;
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

export interface WeatherSuggestion {
  city: string;
  meal_period: string;
  temp_c: number | null;
  condition: string;
  source: 'open-meteo' | 'fallback';
  suggestion_text: string;
  suggested_prompt: string;
}

export interface GroupAllergenConflict {
  allergen: string;
  dish_id: string;
  dish_name: string;
  added_by: string;
  affected_participants: string[];
  warning: string;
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
  items: Array<{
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
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  allergen_conflicts: GroupAllergenConflict[];
  requires_high_value_confirmation: boolean;
}
