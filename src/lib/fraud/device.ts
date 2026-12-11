/**
 * Device signals (C-102; P4-08 plan §3 "Device signals"; COMPLIANCE §2.8): what one row may hold. Hashes are
 * HMAC-SHA256 (32 bytes) or NULL (fingerprint switch off, H1; client IP unknown, M4). The definer
 * `device_signal_upsert` (migration `p4_08_fraud`) checks the same lists and bounds.
 */
export const DEVICE_BROWSER_FAMILIES = [
  "Chrome",
  "Safari",
  "Firefox",
  "Edge",
  "Opera",
  "Samsung Internet",
  "Other",
] as const;
export type DeviceBrowserFamily = (typeof DEVICE_BROWSER_FAMILIES)[number];

/** Which kind of account signed in (rule 6 counts customer accounts only). */
export const DEVICE_SIGNAL_SCOPES = ["customer", "team", "admin"] as const;
/** Where the signal was captured: in-shop captures (approval, request) never count for rule 6 (S2). */
export const DEVICE_SIGNAL_SOURCES = ["sign_in", "approval", "request"] as const;

export const DEVICE_HASH_BYTES = 32;
export const DEVICE_BROWSER_MAX = 20;

/**
 * Ordered: every Chromium browser also says "Chrome/", and Chrome and Firefox on iOS also say "Safari/", so the
 * specific tokens come first. Only the family is kept, never a version or any other part of the header.
 */
const FAMILY_TOKENS: readonly [RegExp, DeviceBrowserFamily][] = [
  [/SamsungBrowser\//, "Samsung Internet"],
  [/\b(?:Edg|EdgA|EdgiOS)\//, "Edge"],
  [/\b(?:OPR|OPiOS|OPT)\//, "Opera"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS|CrMo)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\/|\bAppleWebKit\/.*\bMobile\//, "Safari"],
];

/** The browser family of a User-Agent header (`Other` for anything unknown, empty or missing). */
export function browserFamily(userAgent: string | null | undefined): DeviceBrowserFamily {
  if (!userAgent) return "Other";
  // A real User-Agent is a few hundred characters; the family tokens sit well inside the first 1,000.
  const ua = userAgent.slice(0, 1_000);
  for (const [token, family] of FAMILY_TOKENS) if (token.test(ua)) return family;
  return "Other";
}
