import type { LngLat } from "./geo";

/**
 * Map tiles for the pin maps (P2-05 Settings location; P2-08's /join reuses it). OpenStreetMap's standard raster
 * tiles (OSMF, UK): free, no key, attribution required, light use only (a shop places its pin a few times), so no
 * paid tile service (DECISIONS 1 Dec). The browser sends only the page's origin as Referer (Referrer-Policy) and
 * the tile coordinates. CSP `img-src` allows the origin only on MAP_PAGE_PATHS. Client-safe, no imports beyond types.
 */
export const MAP_TILES = {
  origin: "https://tile.openstreetmap.org",
  attribution: "© OpenStreetMap contributors",
  attributionUrl: "https://www.openstreetmap.org/copyright",
  /** Street level: a shop front sits a few dozen pixels from its neighbours. */
  zoom: 17,
  tileSize: 256,
} as const;

/** Pages that show a pin map: only these get the tile origin in CSP `img-src`. */
export const MAP_PAGE_PATHS: readonly string[] = ["/dashboard/settings", "/join"];

/** Whether the path is one of them (the CSP in src/proxy.ts; links to them load a new document, own-document.ts). */
export const isMapPage = (pathname: string): boolean =>
  MAP_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

export const tileUrl = (z: number, x: number, y: number): string =>
  `${MAP_TILES.origin}/${String(z)}/${String(x)}/${String(y)}.png`;

/** Web Mercator stops here (the tiles are square). */
const MAX_LAT = 85.051_128_78;

/** A point on the whole-world pixel plane at zoom `z` (Web Mercator, `tileSize × 2^z` pixels across). */
export type WorldPoint = { x: number; y: number };

const worldSize = (z: number): number => MAP_TILES.tileSize * 2 ** z;

export function toWorld(p: LngLat, z: number): WorldPoint {
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, p.lat));
  const s = Math.sin((lat * Math.PI) / 180);
  const size = worldSize(z);
  return {
    x: ((p.lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size,
  };
}

export function fromWorld(w: WorldPoint, z: number): LngLat {
  const size = worldSize(z);
  const n = Math.PI - (2 * Math.PI * w.y) / size;
  return {
    lng: (w.x / size) * 360 - 180,
    lat: (180 / Math.PI) * Math.atan(Math.sinh(n)),
  };
}

/** Six decimals (~0.1 m): what the pin keeps, so a save never carries float noise. */
export const roundLngLat = (p: LngLat): LngLat => ({
  lng: Math.round(p.lng * 1e6) / 1e6,
  lat: Math.round(p.lat * 1e6) / 1e6,
});

/** One tile on screen: its URL and where its top-left corner sits relative to the view's top-left. */
export type PlacedTile = { key: string; url: string; left: number; top: number };

/**
 * The tiles that cover a `width × height` view centred on `centre` at zoom `z`, each placed in view pixels.
 * Tiles past the top or bottom of the world are left out; x wraps round the antimeridian.
 */
export function tilesFor(centre: LngLat, z: number, width: number, height: number): PlacedTile[] {
  const t = MAP_TILES.tileSize;
  const c = toWorld(centre, z);
  const left = c.x - width / 2;
  const top = c.y - height / 2;
  const n = 2 ** z;
  const out: PlacedTile[] = [];
  for (let ty = Math.floor(top / t); ty <= Math.floor((top + height) / t); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(left / t); tx <= Math.floor((left + width) / t); tx++) {
      const wx = ((tx % n) + n) % n;
      out.push({
        key: `${String(tx)}:${String(ty)}`,
        url: tileUrl(z, wx, ty),
        left: tx * t - left,
        top: ty * t - top,
      });
    }
  }
  return out;
}

/** The centre after dragging the map by (dx, dy) view pixels (the map moves with the finger; the pin stays put). */
export function panBy(centre: LngLat, z: number, dx: number, dy: number): LngLat {
  const c = toWorld(centre, z);
  return fromWorld({ x: c.x - dx, y: c.y - dy }, z);
}
