import type { CountryCode } from "@/lib/countries";
import type { FeedCategory } from "@/lib/offers/feed";

export type OffersQuery = {
  search: string | null;
  category: FeedCategory | null;
  /** IC-2: the country the page shows; null while only the UK is on, and then no address names one. */
  country: CountryCode | null;
};

/** The feed's address for a search, a category and a country (never a location). */
export function offersHref({ search, category, country }: OffersQuery): string {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (category) params.set("c", category);
  if (country) params.set("country", country);
  const text = params.toString();
  return text ? `/offers?${text}` : "/offers";
}
