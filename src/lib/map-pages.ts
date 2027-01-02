/**
 * Pages that show a pin map: only these get the tile origin in CSP `img-src` (src/proxy.ts), and links to them load a
 * new document (own-document.ts). Apart from the map's own code (`map-tiles.ts`): every link of the app reads this.
 */
export const MAP_PAGE_PATHS: readonly string[] = ["/dashboard/settings", "/join"];

export const isMapPage = (pathname: string): boolean =>
  MAP_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
