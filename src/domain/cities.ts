export interface CityCoordinates {
  city: SupportedCity;
  lat: number;
  lng: number;
}

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export type SupportedCity = (typeof SUPPORTED_CITIES)[number];

/**
 * Mean (lat, lng) centroids computed directly from the 20 restaurants per city
 * in data/twiggy_genie_v1/restaurants.json.
 */
export const CITY_CENTROIDS: Record<SupportedCity, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Pune: { lat: 18.51159, lng: 73.87447 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
};

const CITY_ALIASES: Record<string, SupportedCity> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  bom: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  ncr: 'Delhi',
  hyderabad: 'Hyderabad',
  hyd: 'Hyderabad',
  pune: 'Pune',
  poona: 'Pune',
  chennai: 'Chennai',
  madras: 'Chennai',
};

export function normalizeCityName(input: string): SupportedCity | null {
  const key = input.trim().toLowerCase().replace(/\s+/g, ' ');
  return CITY_ALIASES[key] ?? null;
}

export function resolveCityCoordinates(cityInput: string): CityCoordinates {
  const canonical = normalizeCityName(cityInput);
  if (!canonical) {
    throw new Error(
      `Unsupported city "${cityInput}". Supported cities: ${SUPPORTED_CITIES.join(', ')}`,
    );
  }
  const coords = CITY_CENTROIDS[canonical];
  return {
    city: canonical,
    lat: coords.lat,
    lng: coords.lng,
  };
}
