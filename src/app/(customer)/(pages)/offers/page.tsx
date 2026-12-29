import { cookies } from "next/headers";
import { LazyPushExplainer } from "@/features/notifications/LazyPushExplainer";
import { OffersPrompt } from "@/features/notifications/OffersPrompt";
import type { OffersQuery } from "@/features/offers-feed/href";
import { OffersPage } from "@/features/offers-feed/OffersPage";
import { MARKETING_CONSENT_VERSION, marketingConsentParts } from "@/lib/marketing-consent";
import { COUNTRY_COOKIE, offersCountry } from "@/lib/offers/country";
import { isFeedCategory, normaliseSearch } from "@/lib/offers/feed";
import { requireCustomer } from "@/server/authz";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { gateCustomerRoute } from "@/server/portal/gate";
import { listOwnCountries, listOwnOffersPromptShops } from "@/server/repos/memberships";
import { loadDrops, loadFeatured, loadFeed, loadSavedIds } from "@/server/services/offers-feed";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offers" };

/**
 * The public offers feed (P3-05): `?q=` searches, `?c=` picks a category, `?country=` the country (IC-2, only while more
 * than one is on); a location never reaches the URL.
 */
export default async function Offers({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/offers");
  const { q, c, country: address } = await searchParams;
  const viewer = principal ? await requireCustomer(principal) : null;
  const countries = await shopCountriesForRequest();
  const country = await offersCountry({
    address,
    cookie: (await cookies()).get(COUNTRY_COOKIE)?.value,
    on: countries,
    own: () => (viewer ? listOwnCountries(viewer) : Promise.resolve([])),
  });
  const query: OffersQuery = {
    search: normaliseSearch(q),
    category: isFeedCategory(c) ? c : null,
    country: countries.length > 1 ? country : null,
  };
  const now = new Date();
  const whole = !query.search && !query.category;
  const [page, drops, featured] = await Promise.all([
    loadFeed(
      viewer,
      { search: query.search, category: query.category, countries: [country], after: null },
      now,
    ),
    whole ? loadDrops(viewer, [country], now) : [],
    whole ? loadFeatured(viewer, [country], now) : [],
  ]);
  const savedIds = await loadSavedIds(viewer, [...page.cards, ...drops, ...featured]);
  // fix-qa-1212 Customer 6: the viewer's live shops whose offers they haven't answered yet, as one-tap consent cards
  // (three at most: the rest are in the notification settings).
  const notOptedIn = viewer ? await listOwnOffersPromptShops(viewer, { limit: 3 }) : [];
  return (
    <OffersPage
      query={query}
      countries={countries}
      page={page}
      drops={drops}
      featured={featured}
      savedIds={savedIds}
      signedIn={viewer !== null}
      now={now}
      prompts={
        viewer ? (
          <>
            {notOptedIn.length > 0 ? (
              <section
                aria-label="Get offers from your shops"
                className="grid gap-3 md:grid-cols-2 lg:grid-cols-3"
                data-testid="offers-prompts"
              >
                {notOptedIn.map((s) => (
                  <OffersPrompt
                    key={s.shopId}
                    shopId={s.shopId}
                    shopName={s.name}
                    consent={{
                      version: MARKETING_CONSENT_VERSION,
                      ...marketingConsentParts(s.name),
                    }}
                  />
                ))}
              </section>
            ) : null}
            <LazyPushExplainer />
          </>
        ) : null
      }
    />
  );
}
