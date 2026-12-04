import type { FeedCategory } from "@/lib/offers/feed";

export type OffersQuery = { search: string | null; category: FeedCategory | null };

/** The feed's address for a search and a category (never a location). */
export function offersHref({ search, category }: OffersQuery): string {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (category) params.set("c", category);
  const text = params.toString();
  return text ? `/offers?${text}` : "/offers";
}
