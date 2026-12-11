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
