import { LazyPushExplainer } from "@/features/notifications/LazyPushExplainer";
import { OffersPrompt } from "@/features/notifications/OffersPrompt";
import type { OffersQuery } from "@/features/offers-feed/href";
import { OffersPage } from "@/features/offers-feed/OffersPage";
import { MARKETING_CONSENT_VERSION, marketingConsentParts } from "@/lib/marketing-consent";
import { isFeedCategory, normaliseSearch } from "@/lib/offers/feed";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { listOwnNotificationShops } from "@/server/repos/memberships";
import { loadDrops, loadFeatured, loadFeed, loadSavedIds } from "@/server/services/offers-feed";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offers" };

/** The public offers feed (P3-05): `?q=` searches, `?c=` picks a category; a location never reaches the URL. */
export default async function Offers({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/offers");
  const { q, c } = await searchParams;
  const query: OffersQuery = { search: normaliseSearch(q), category: isFeedCategory(c) ? c : null };
  const viewer = principal ? await requireCustomer(principal) : null;
  const now = new Date();
  const whole = !query.search && !query.category;
  const [page, drops, featured] = await Promise.all([
    loadFeed(viewer, { ...query, after: null }, now),
    whole ? loadDrops(viewer, now) : [],
    whole ? loadFeatured(viewer, now) : [],
  ]);
  const savedIds = await loadSavedIds(viewer, [...page.cards, ...drops, ...featured]);
  // fix-qa-1212 Customer 6: the viewer's live shops that don't send them offers yet, as one-tap consent cards (three
  // at most: the rest are in the notification settings). A suspended or closed shop gets no card, as on its page.
  const notOptedIn = viewer
    ? (await listOwnNotificationShops(viewer))
        .filter((s) => s.live && !s.marketingOptIn)
        .slice(0, 3)
    : [];
  return (
    <OffersPage
      query={query}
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
