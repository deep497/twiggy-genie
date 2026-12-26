/**
 * Assumed average urban two-wheeler delivery speed across the 6 Indian cities (km/h).
 */
export const ASSUMED_CITY_SPEED_KMH = 22;

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance between two WGS84 coordinates in kilometres.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Travel time in whole minutes for a given distance at assumed city speed.
 * Any positive distance takes at least 1 minute.
 */
export function computeTravelMinutes(
  distanceKm: number,
  speedKmh: number = ASSUMED_CITY_SPEED_KMH,
): number {
  if (distanceKm <= 0) return 0;
  if (speedKmh <= 0) {
    throw new Error('City delivery speed must be positive');
  }
  return Math.max(1, Math.ceil((distanceKm / speedKmh) * 60));
}

export interface EtaInput {
  prepMinutes: number;
  restaurantLat: number;
  restaurantLng: number;
  userLat: number;
  userLng: number;
  speedKmh?: number;
}

export interface EtaResult {
  etaMinutes: number;
  prepMinutes: number;
  travelMinutes: number;
  distanceKm: number;
}

/**
 * Delivery ETA = prep_minutes + ceil((haversine_km / ASSUMED_CITY_SPEED_KMH) * 60).
 */
export function computeEta(input: EtaInput): EtaResult {
  const distanceKm = Number(
    haversineKm(
      input.restaurantLat,
      input.restaurantLng,
      input.userLat,
      input.userLng,
    ).toFixed(2),
  );
  const travelMinutes = computeTravelMinutes(distanceKm, input.speedKmh);
  const prepMinutes = Math.max(0, Math.round(input.prepMinutes));
  return {
    etaMinutes: prepMinutes + travelMinutes,
    prepMinutes,
    travelMinutes,
    distanceKm,
  };
}

/**
 * Delivery fee in INR: Rs 0 for orders >= Rs 300 or Rs 25 flat otherwise,
 * kept predictable so budget constraints in evals remain transparent.
 */
export function computeDeliveryFee(subtotalAmount: number): number {
  if (subtotalAmount <= 0) return 0;
  return subtotalAmount >= 300 ? 0 : 25;
}
