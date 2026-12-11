/**
 * The Market's screens (P4-01 step G): pure helpers for the URLs, the "posted" line and labels. Client-safe.
 */
import type { MarketplaceCategory } from "@/lib/content-settings";
import { normaliseMarketSearch } from "@/lib/marketplace/feed";

export type MarketHrefQuery = { search: string | null; category: string | null };

/** The Market's address for a search and a category (never a place: near me travels in a POST body only). */
export function marketHref({ search, category }: MarketHrefQuery): string {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (category) params.set("c", category);
  const text = params.toString();
  return text ? `/market?${text}` : "/market";
}

/** `?q=` and `?c=` as the page reads them: a search of 3+ characters and a known category slug, else null. */
export function marketQueryOf(
  params: Record<string, string | string[] | undefined>,
  categories: readonly MarketplaceCategory[],
): MarketHrefQuery {
  const q = typeof params.q === "string" ? params.q : null;
  const c = typeof params.c === "string" ? params.c : null;
  return {
    search: normaliseMarketSearch(q),
    category: c && categories.some((k) => k.slug === c) ? c : null,
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

/** "Posted just now", "Posted 5 minutes ago", "Posted 2 hours ago", "Posted yesterday", "Posted 3 days ago". */
export function postedLabel(postedAt: string, now: number): string {
  const age = Math.max(0, now - Date.parse(postedAt));
  if (age < MINUTE) return "Posted just now";
  if (age < HOUR) return `Posted ${plural(Math.floor(age / MINUTE), "minute")} ago`;
  if (age < DAY) return `Posted ${plural(Math.floor(age / HOUR), "hour")} ago`;
  const days = Math.floor(age / DAY);
  return days === 1 ? "Posted yesterday" : `Posted ${String(days)} days ago`;
}

/** The short form on a card: "Just now", "5m ago", "2h ago", "3d ago". */
export function postedShort(postedAt: string, now: number): string {
  const age = Math.max(0, now - Date.parse(postedAt));
  if (age < MINUTE) return "Just now";
  if (age < HOUR) return `${String(Math.floor(age / MINUTE))}m ago`;
  if (age < DAY) return `${String(Math.floor(age / HOUR))}h ago`;
  return `${String(Math.floor(age / DAY))}d ago`;
}

/** A category's label from the content setting; an unknown slug (the list changed) reads "Other". */
export function categoryLabel(slug: string, categories: readonly MarketplaceCategory[]): string {
  return categories.find((c) => c.slug === slug)?.label ?? "Other";
}

/** "Private seller" or "Business" (PRODUCT §13 labels). */
export const sellerTypeLabel = (t: "private" | "business"): string =>
  t === "business" ? "Business" : "Private seller";

/** "Under 1 km" below a kilometre, else whole kilometres. */
export function nearLabel(distanceM: number): string {
  if (distanceM < 1_000) return "Under 1 km";
  return `${String(Math.round(distanceM / 1_000))} km away`;
}
