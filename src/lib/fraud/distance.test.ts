import { describe, expect, it } from "vitest";
import { farFromShopDistance, haversineKm, requestPosition, roundKm } from "./distance";

const LONDON = { lat: 51.5074, lng: -0.1278 };
const PARIS = { lat: 48.8566, lng: 2.3522 };
/** One degree of latitude in km on the mean Earth radius (6,371.0088 km). */
const KM_PER_DEG = 111.19508023353292;
/** A point `km` due north of `p`. */
const north = (p: { lat: number; lng: number }, km: number) => ({
  lat: p.lat + km / KM_PER_DEG,
  lng: p.lng,
});

describe("[P4-08] haversineKm (M6: distance in JS, never SQL in the request tx)", () => {
  it("[P4-08] matches known pairs", () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.195, 3);
    expect(haversineKm(LONDON, PARIS)).toBeCloseTo(343.557, 2);
    expect(haversineKm({ lat: 51.5014, lng: -0.1419 }, { lat: 51.5007, lng: -0.1246 })).toBeCloseTo(
      1.2,
      2,
    );
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 180 })).toBeCloseTo(20_015.114, 2);
    expect(haversineKm(LONDON, LONDON)).toBe(0);
  });

  it("[P4-08] is symmetric and takes the short way across the antimeridian", () => {
    expect(haversineKm(PARIS, LONDON)).toBeCloseTo(haversineKm(LONDON, PARIS), 9);
    expect(haversineKm({ lat: 0, lng: 179.9 }, { lat: 0, lng: -179.9 })).toBeCloseTo(22.239, 2);
  });

  it("[P4-08] rounds to 0.1 km", () => {
    expect(roundKm(3.04)).toBe(3);
    expect(roundKm(3.06)).toBe(3.1);
    expect(roundKm(343.5565)).toBe(343.6);
    expect(roundKm(0)).toBe(0);
  });
});

describe("[P4-08] requestPosition: zod bounds, strict", () => {
  it("[P4-08] accepts the edges and refuses anything past them or any extra key", () => {
    expect(requestPosition.safeParse({ lat: -90, lng: -180, accuracy: 0 }).success).toBe(true);
    expect(requestPosition.safeParse({ lat: 90, lng: 180, accuracy: 100_000 }).success).toBe(true);
    for (const bad of [
      { lat: 90.0001, lng: 0, accuracy: 10 },
      { lat: 0, lng: -180.0001, accuracy: 10 },
      { lat: 0, lng: 0, accuracy: 100_001 },
      { lat: 0, lng: 0, accuracy: -1 },
      { lat: Number.NaN, lng: 0, accuracy: 10 },
      { lat: 0, lng: 0, accuracy: 10, address: "1 High St" },
      { lat: 0, lng: 0 },
    ]) {
      expect(requestPosition.safeParse(bad).success).toBe(false);
    }
  });
});

describe("[P4-08] farFromShopDistance: the rounded km for the outbox row, or nothing", () => {
  it("[P4-08] 3.0 km (rounded) writes nothing; 3.1 km writes the rounded distance only", () => {
    expect(farFromShopDistance({ ...north(LONDON, 3.04), accuracy: 20 }, LONDON)).toBeNull();
    expect(farFromShopDistance({ ...north(LONDON, 3.06), accuracy: 20 }, LONDON)).toEqual({
      distanceKm: 3.1,
    });
    expect(farFromShopDistance({ ...PARIS, accuracy: 20 }, LONDON)).toEqual({ distanceKm: 343.6 });
  });

  it("[P4-08] accuracy 1,000 m counts; 1,001 m is silent", () => {
    expect(farFromShopDistance({ ...PARIS, accuracy: 1_000 }, LONDON)).toEqual({
      distanceKm: 343.6,
    });
    expect(farFromShopDistance({ ...PARIS, accuracy: 1_001 }, LONDON)).toBeNull();
  });

  it("[P4-08] silent with no position, an out-of-bounds one, or a shop without a point", () => {
    expect(farFromShopDistance(null, LONDON)).toBeNull();
    expect(farFromShopDistance(undefined, LONDON)).toBeNull();
    expect(farFromShopDistance({ lat: 91, lng: 0, accuracy: 10 }, LONDON)).toBeNull();
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, null)).toBeNull();
  });

  it("[P4-08] any error in the distance computation = no position (M6)", () => {
    const boom = () => {
      throw new Error("bad maths");
    };
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, LONDON, boom)).toBeNull();
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, LONDON, () => Number.NaN)).toBeNull();
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, LONDON, () => -5)).toBeNull();
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, { lat: Number.NaN, lng: 0 })).toBeNull();
  });

  it("[P4-10] an infinite distance is an error too, never a flag (mutation, criterion 4)", () => {
    expect(
      farFromShopDistance({ ...PARIS, accuracy: 10 }, LONDON, () => Number.POSITIVE_INFINITY),
    ).toBeNull();
  });

  it("[P4-10] with no shop point the position is never measured: it goes nowhere (M6; mutation, criterion 4)", () => {
    const calls: unknown[] = [];
    const spy = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
      calls.push([a, b]);
      return 343.6;
    };
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, null, spy)).toBeNull();
    expect(farFromShopDistance(null, null, spy)).toBeNull();
    expect(farFromShopDistance(undefined, LONDON, spy)).toBeNull();
    expect(calls).toEqual([]);
    expect(farFromShopDistance({ ...PARIS, accuracy: 10 }, LONDON, spy)).toEqual({
      distanceKm: 343.6,
    });
    expect(calls).toEqual([[{ lat: PARIS.lat, lng: PARIS.lng }, LONDON]]);
  });
});
