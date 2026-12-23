/**
 * Pure Web Push helpers shared by the browser flow (src/features/notifications/push-client.ts) and its tests (P3-07).
 */
export type PushState = "unsupported" | "webview" | "needs-install" | "denied" | "off" | "on";

/** "Not now" on the explainer: never shown again by itself (push stays one switch away in the settings). */
export const PUSH_ASK_KEY = "moz:push-ask";

/** "Not now" on the Wallet's offers card: it stays away on this device (each shop's page has its own, and Offers still asks). */
export const OFFERS_ASK_KEY = "moz:offers-ask";

/** "Not now" on one shop's page: its card is folded to a line on this device, until a sign-out. */
export const offersAskKey = (shopId: string): string => `${OFFERS_ASK_KEY}:${shopId}`;

/** Fired when a member says yes to a shop's offers, so the page can offer notifications there and then. */
export const OFFERS_ACCEPTED_EVENT = "moz:offers-accepted";

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Whether a subscription was made with this application server key (else it must be replaced, MUST 1). */
export function sameKey(current: ArrayBuffer | null | undefined, key: Uint8Array): boolean {
  if (!current) return false;
  const a = new Uint8Array(current);
  return a.length === key.length && a.every((b, i) => b === key[i]);
}

/** iPhone or iPad (iPadOS reports a Mac with touch). */
export function isIosDevice(nav: { userAgent: string; maxTouchPoints?: number }): boolean {
  return (
    /iPhone|iPad|iPod/.test(nav.userAgent) ||
    (/Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1)
  );
}

/** The explainer shows once there are points (the meaningful moment), push could be turned on, and "Not now" wasn't pressed. */
export function explainerVisible(s: {
  state: PushState | null;
  dismissed: boolean;
  hasPoints: boolean;
}): boolean {
  return s.hasPoints && !s.dismissed && (s.state === "off" || s.state === "needs-install");
}
