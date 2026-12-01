import { describe, expect, it } from "vitest";
import { fromWorld, MAP_TILES, panBy, roundLngLat, tilesFor, toWorld } from "./map-tiles";
import { distanceMetres } from "./shop-settings";

const KINGS_CROSS = { lng: -0.1246, lat: 51.5308 };

describe("[P2-05] map tiles: Web Mercator", () => {
  it("puts (0, 0) at the middle of the world and round-trips a London point", () => {
    expect(toWorld({ lng: 0, lat: 0 }, 0)).toEqual({ x: 128, y: 128 });
    const back = fromWorld(toWorld(KINGS_CROSS, 17), 17);
    expect(back.lng).toBeCloseTo(KINGS_CROSS.lng, 9);
    expect(back.lat).toBeCloseTo(KINGS_CROSS.lat, 9);
  });

  it("finds the same tile as the OSM wiki's slippy-map formula (tan/sec form) at zoom 17", () => {
    const w = toWorld(KINGS_CROSS, 17);
    const n = 2 ** 17;
    const r = (KINGS_CROSS.lat * Math.PI) / 180;
    const x = Math.floor(((KINGS_CROSS.lng + 180) / 360) * n);
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    expect(Math.floor(w.x / 256)).toBe(x);
    expect(Math.floor(w.y / 256)).toBe(y);
    expect(x).toBe(65490);
  });

  it("clamps latitudes past the Mercator limit instead of returning Infinity", () => {
    const top = toWorld({ lng: 0, lat: 90 }, 2);
    expect(Number.isFinite(top.y)).toBe(true);
    expect(top.y).toBeCloseTo(0, 6);
  });

  it("pans: dragging the map 100 px right moves the centre west by 100 px of world, about 74 m at zoom 17 in London", () => {
    const moved = panBy(KINGS_CROSS, MAP_TILES.zoom, 100, 0);
    expect(moved.lng).toBeLessThan(KINGS_CROSS.lng);
    expect(moved.lat).toBeCloseTo(KINGS_CROSS.lat, 9);
    const m = distanceMetres(KINGS_CROSS, moved);
    // 156 543 m/px at zoom 0 × cos(51.53°) / 2^17 = 0.743 m/px.
    expect(m).toBeGreaterThan(72);
    expect(m).toBeLessThan(76);
  });

  it("rounds to six decimals", () => {
    expect(roundLngLat({ lng: -0.12345678, lat: 51.987654321 })).toEqual({
      lng: -0.123457,
      lat: 51.987654,
    });
  });
});

describe("[P2-05] map tiles: covering a view", () => {
  it("covers a 320 × 240 view with whole tiles placed around the centre", () => {
    const tiles = tilesFor(KINGS_CROSS, 17, 320, 240);
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    expect(tiles.length).toBeLessThanOrEqual(6);
    for (const t of tiles) {
      expect(t.url).toMatch(/^https:\/\/tile\.openstreetmap\.org\/17\/\d+\/\d+\.png$/);
      expect(t.left).toBeGreaterThan(-256);
      expect(t.left).toBeLessThan(320);
      expect(t.top).toBeGreaterThan(-256);
      expect(t.top).toBeLessThan(240);
    }
    expect(new Set(tiles.map((t) => t.key)).size).toBe(tiles.length);
  });

  it("drops rows past the poles and wraps x round the antimeridian", () => {
    const nearPole = tilesFor({ lng: 179.99, lat: 85 }, 1, 600, 600);
    expect(nearPole.every((t) => /\/1\/[01]\/[01]\.png$/.test(t.url))).toBe(true);
  });
});
