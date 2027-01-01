import { leaveSheets } from "@/components/ui/sheet-history";
import { isMapPage } from "@/lib/map-tiles";
import type { MouseEvent } from "react";

/**
 * A page with a pin map must be its own document (P5-14): the CSP belongs to the document, and only the map pages'
 * lets the tile server in, so a client-side navigation from any other page kept that page's CSP and the map stayed
 * blank. Call it from a link's `onClick`: for a plain click to a map page from a page that isn't one, it stops the
 * router and loads the page itself (true). From a map page the router stays in charge, so nothing typed is lost.
 */
export function ownDocumentClick(
  e: MouseEvent<HTMLAnchorElement>,
  load: (href: string) => void = (href) => {
    window.location.assign(href);
  },
): boolean {
  const { href, pathname, origin, target } = e.currentTarget;
  const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  if (!plain || e.defaultPrevented || (target && target !== "_self")) return false;
  if (origin !== window.location.origin) return false;
  if (!isMapPage(pathname) || isMapPage(window.location.pathname)) return false;
  e.preventDefault();
  // From the "More" sheet: closing it goes one step back in the history, which would cancel the load.
  void leaveSheets().then(() => {
    load(href);
  });
  return true;
}
