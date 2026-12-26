export interface WeatherSuggestion {
  city: string;
  meal_period: string;
  temp_c: number | null;
  condition: string;
  source: 'open-meteo' | 'fallback';
  suggestion_text: string;
  suggested_prompt: string;
}

interface CachedWeather {
  temp_c: number;
  condition: string;
  fetchedAt: number;
}

const weatherCache = new Map<string, CachedWeather>();
const CACHE_TTL_MS = 15 * 60 * 1000;

function mapWmoCode(code: number): string {
  if (code === 0) return 'Clear';
  if (code >= 1 && code <= 3) return 'Partly Cloudy';
  if (code === 45 || code === 48) return 'Foggy';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'Rainy';
  if (code >= 71 && code <= 77) return 'Snowy';
  if (code >= 95) return 'Thunderstorm';
  return 'Mild';
}

export function getMealPeriod(hour: number = new Date().getHours()): string {
  if (hour < 11) return 'Breakfast';
  if (hour < 16) return 'Lunch';
  if (hour < 19) return 'Evening Snacks';
  return 'Dinner';
}

export async function getTimeAndWeatherSuggestion(params: {
  city: string;
  lat: number;
  lng: number;
  budget: number;
  hour?: number;
}): Promise<WeatherSuggestion> {
  const mealPeriod = getMealPeriod(params.hour);
  const cacheKey = params.city;
  let tempC: number | null = null;
  let condition = 'Pleasant';
  let source: 'open-meteo' | 'fallback' = 'fallback';

  const cached = weatherCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    tempC = cached.temp_c;
    condition = cached.condition;
    source = 'open-meteo';
  } else {
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${params.lat}&longitude=${params.lng}&current=temperature_2m,weather_code`;
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        const data = (await res.json()) as {
          current?: { temperature_2m?: number; weather_code?: number };
        };
        if (typeof data.current?.temperature_2m === 'number') {
          tempC = Math.round(data.current.temperature_2m);
          condition =
            typeof data.current.weather_code === 'number'
              ? mapWmoCode(data.current.weather_code)
              : 'Mild';
          source = 'open-meteo';
          weatherCache.set(cacheKey, {
            temp_c: tempC,
            condition,
            fetchedAt: Date.now(),
          });
        }
      }
    } catch {
      // Graceful fallback when network/weather API is unavailable
    }
  }

  let suggestionText: string;
  let suggestedPrompt: string;

  const isRainy = condition === 'Rainy' || condition === 'Thunderstorm';
  const isHot = tempC !== null && tempC >= 30;
  const isCool = tempC !== null && tempC <= 21;

  if (isRainy) {
    suggestionText = `${condition}${tempC !== null ? ` (${tempC}°C)` : ''} in ${params.city} — perfect for hot chai-time snacks or spicy comfort food.`;
    suggestedPrompt = `Suggest hot spicy ${mealPeriod.toLowerCase()} comfort food under Rs ${params.budget}`;
  } else if (isHot) {
    suggestionText = `Warm ${tempC}°C ${mealPeriod.toLowerCase()} in ${params.city} — try light Healthy bowls or cool Desserts.`;
    suggestedPrompt = `Suggest something light and healthy or a dessert under Rs ${params.budget}`;
  } else if (isCool) {
    suggestionText = `Cool ${tempC}°C ${mealPeriod.toLowerCase()} in ${params.city} — great for warm Biryani or North Indian.`;
    suggestedPrompt = `Find warm Biryani or North Indian ${mealPeriod.toLowerCase()} under Rs ${params.budget}`;
  } else {
    const tempPart = tempC !== null ? ` (${tempC}°C, ${condition})` : '';
    const mealMap: Record<string, string> = {
      Breakfast: 'South Indian breakfast like dosa or idli',
      Lunch: 'balanced lunch under budget',
      'Evening Snacks': 'quick Street Food or South Indian snacks',
      Dinner: 'highly rated dinner under budget',
    };
    suggestionText = `${mealPeriod} time in ${params.city}${tempPart} — explore top picks within Rs ${params.budget}.`;
    suggestedPrompt = `Suggest ${mealMap[mealPeriod] ?? 'something good'} under Rs ${params.budget}`;
  }

  return {
    city: params.city,
    meal_period: mealPeriod,
    temp_c: tempC,
    condition,
    source,
    suggestion_text: suggestionText,
    suggested_prompt: suggestedPrompt,
  };
}
