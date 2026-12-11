import { z } from "zod";
import { farFromShop } from "./rules";

/**
 * Rule 10's distance (P4-08 plan §2, design check M6): computed in JS from the shop point the request service has
 * already loaded, never in SQL inside the request transaction. The position is used for this one computation and
 * goes nowhere else (not stored, logged or queued); only the rounded distance may reach an outbox row.
 */

export type Point = { lat: number; lng: number };

/** The mean Earth radius (IUGG), km. */
const EARTH_RADIUS_KM = 6_371.0088;
const rad = (deg: number): number => (deg * Math.PI) / 180;

/** Great-circle distance in km (haversine). */
export function haversineKm(a: Point, b: Point): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Rounded to 0.1 km (the only precision a flag or an outbox row ever holds). */
export const roundKm = (km: number): number => Math.round(km * 10) / 10;

/** The optional position a points request may carry (browser Geolocation; accuracy in metres). */
export const requestPosition = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(100_000),
  })
  .strict();
export type RequestPosition = z.infer<typeof requestPosition>;

/**
 * The rounded distance to put in a `fraud:request-distance` outbox row, or null for no row: no position, one out of
 * bounds, accuracy worse than 1 km, no shop point, a distance within 3.0 km, or any error while measuring (an error
 * counts as no position, M6).
 */
export function farFromShopDistance(
  position: unknown,
  shop: Point | null,
  measure: (a: Point, b: Point) => number = haversineKm,
): { distanceKm: number } | null {
  if (position === null || position === undefined || !shop) return null;
  const parsed = requestPosition.safeParse(position);
  if (!parsed.success) return null;
  const { lat, lng, accuracy } = parsed.data;
  let km: number;
  try {
    km = measure({ lat, lng }, shop);
  } catch {
    return null;
  }
  if (!Number.isFinite(km) || km < 0) return null;
  const distanceKm = roundKm(km);
  return farFromShop({ distanceKm, accuracyM: accuracy }) ? { distanceKm } : null;
}
