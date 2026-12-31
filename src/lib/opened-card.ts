/**
 * The Wallet card that was opened, so that going back to the Wallet returns to it (WCAG 2.4.3; P5-14): its shop page's
 * path, kept while the person stays on that shop's pages and the Wallet. In memory only: a full page load starts at
 * the top.
 */
let opened: string | null = null;

const WALLET = "/wallet";

/** A Wallet card's link was followed (`TransitionLink`, `wipe="open"`). */
export function rememberOpenedCard(href: string): void {
  opened = new URL(href, location.href).pathname;
}

/** Whether this is the card that was opened; for the Wallet's own rendering (a folded stack opens for it). */
export const isOpenedCard = (path: string): boolean => opened !== null && opened === path;

/** The page changed: the card to go back to when this is the Wallet. Any page but the Wallet and the shop's forgets it. */
export function cardToReturnTo(pathname: string): string | null {
  if (pathname === WALLET) return opened;
  if (opened !== null && pathname !== opened && !pathname.startsWith(`${opened}/`)) opened = null;
  return null;
}
