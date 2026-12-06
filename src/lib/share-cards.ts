import { z } from "zod";
import { charIndex, normaliseBannerText } from "@/lib/offers/banner-charset";

/**
 * Share cards (P3-12; PRODUCT §11, DESIGN §11, SECURITY §7): PNGs of a reward unlocked, an ingot filled and the
 * monthly recap, at 1080×1350 and 1080×1920, shared with Web Share (files) or downloaded.
 *
 * The render input is built only by `shareCardInput`: a whitelist per kind, so phone, email, member ID, tokens,
 * ids and the customer's name never reach the renderer, whatever the caller passes. `canonicalCardInput` is the
 * stable text the cache key hashes (src/server/share-cards/key.ts). Pure, shared by server and client.
 */
export const SHARE_CARD_KINDS = ["reward", "ingot", "recap"] as const;
export type ShareCardKind = (typeof SHARE_CARD_KINDS)[number];

export const CARD_SIZES = {
  portrait: { width: 1080, height: 1350 },
  story: { width: 1080, height: 1920 },
} as const;
export type CardSize = keyof typeof CARD_SIZES;

/** The longest shop name or reward label a card takes (the database bounds: rewards.label ≤ 120). */
export const CARD_TEXT_MAX = 120;

const text = z.string().trim().min(1).max(CARD_TEXT_MAX);
const count = z.number().int().min(0).max(1_000_000);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

const rewardSource = z.object({ shopName: text, label: text });
const ingotSource = z.object({ shopName: text, ingotNumber: count.min(1) });
const recapSource = z.object({
  month,
  visits: count.min(1),
  gold: count,
  ingots: count,
  favouriteShopName: text,
});

export type RewardCardInput = { kind: "reward"; shopName: string; rewardLabel: string };
export type IngotCardInput = { kind: "ingot"; shopName: string; ingotNumber: number };
export type RecapCardInput = {
  kind: "recap";
  monthLabel: string;
  visits: number;
  gold: number;
  ingots: number;
  favouriteShopName: string;
};
export type ShareCardInput = RewardCardInput | IngotCardInput | RecapCardInput;

/**
 * Shop-written text as a card draws it: only the characters the bundled fonts draw (the banner charset: Latin
 * letters, £, accents, typographic quotes and dashes), whitespace runs as one space. Anything else (an emoji, a
 * CJK character) is left out, never looked up elsewhere: the renderer would otherwise fetch a fallback font or
 * emoji image from the internet for it. Nothing drawable left → `fallback`.
 */
export function cardText(s: string, fallback: string): string {
  const kept = Array.from(normaliseBannerText(s))
    .filter((ch) => charIndex(ch) >= 0)
    .join("");
  const out = kept.replace(/\s+/g, " ").trim();
  return out === "" ? fallback : out;
}

const SHOP_FALLBACK = "a Moz Rewards shop";
const REWARD_FALLBACK = "A reward";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** `March 2026` for `2026-03` (a calendar month, no time zone involved). */
export function recapMonthLabel(yyyyMm: string): string {
  const m = month.parse(yyyyMm);
  return `${MONTH_NAMES[Number(m.slice(5, 7)) - 1] ?? ""} ${m.slice(0, 4)}`;
}

/**
 * The render input for a card, picked field by field from `source` (a reward row or a recap, possibly joined to
 * more). Throws on a missing or out-of-range field: a programming error, never a card with a blank line.
 */
export function shareCardInput(kind: ShareCardKind, source: unknown): ShareCardInput {
  switch (kind) {
    case "reward": {
      const s = rewardSource.parse(source);
      return {
        kind,
        shopName: cardText(s.shopName, SHOP_FALLBACK),
        rewardLabel: cardText(s.label, REWARD_FALLBACK),
      };
    }
    case "ingot": {
      const s = ingotSource.parse(source);
      return { kind, shopName: cardText(s.shopName, SHOP_FALLBACK), ingotNumber: s.ingotNumber };
    }
    case "recap": {
      const s = recapSource.parse(source);
      return {
        kind,
        monthLabel: recapMonthLabel(s.month),
        visits: s.visits,
        gold: s.gold,
        ingots: s.ingots,
        favouriteShopName: cardText(s.favouriteShopName, SHOP_FALLBACK),
      };
    }
  }
}

/** Stable JSON of a flat card input (keys sorted), so the same values give the same cache key. */
export function canonicalCardInput(input: Readonly<Record<string, string | number>>): string {
  return JSON.stringify(
    Object.keys(input)
      .sort()
      .map((k) => [k, input[k]]),
  );
}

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
