/**
 * Share cards (P3-12): the zod-free parts, shared by the server and the browser's share button (kinds, sizes, file
 * names, the share-or-download decision). `@/lib/share-cards` re-exports all of it; client code imports this module
 * so zod (31 KB gzip) stays out of customer bundles (P5-08 step D, `src/lib/client-bundle.guard.test.ts`).
 */
export const SHARE_CARD_KINDS = ["reward", "ingot", "recap"] as const;
export type ShareCardKind = (typeof SHARE_CARD_KINDS)[number];

export const CARD_SIZES = {
  portrait: { width: 1080, height: 1350 },
  story: { width: 1080, height: 1920 },
} as const;
export type CardSize = keyof typeof CARD_SIZES;

const isOneOf = <T extends string>(list: readonly T[], v: string | null): v is T =>
  v !== null && (list as readonly string[]).includes(v);

export const parseCardKind = (v: string | null): ShareCardKind | null =>
  isOneOf(SHARE_CARD_KINDS, v) ? v : null;

/** `?size=` from a card URL: absent → portrait; anything but the two sizes → null (the route answers 404). */
export function parseCardSize(v: string | null): CardSize | null {
  if (v === null) return "portrait";
  return isOneOf(Object.keys(CARD_SIZES) as CardSize[], v) ? v : null;
}

export const cardFileName = (kind: ShareCardKind, size: CardSize): string =>
  `moz-rewards-${kind}-${size}.png`;

/** The parts of `navigator` the share decision reads (absent members are treated as unsupported). */
export type ShareNavigator = {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
};

/** Web Share with files where the browser says it can share these files; otherwise a download (DESIGN §11). */
export function chooseShareMethod(
  nav: ShareNavigator | undefined,
  files: File[],
): "share" | "download" {
  if (typeof nav?.share !== "function" || typeof nav.canShare !== "function") return "download";
  try {
    return nav.canShare({ files }) ? "share" : "download";
  } catch {
    return "download";
  }
}

/** The user closed the share sheet: not an error (no toast, no download). */
export const isShareCancel = (err: unknown): boolean =>
  err instanceof DOMException && err.name === "AbortError";
