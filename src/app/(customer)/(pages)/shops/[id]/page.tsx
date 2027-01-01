import { cache } from "react";
import { JoinCta } from "@/features/join/JoinCta";
import { LazyPushExplainer } from "@/features/notifications/LazyPushExplainer";
import { ShopOffersPrompt } from "@/features/notifications/ShopOffersPrompt";
import { ShopOffers } from "@/features/offers-feed/ShopOffers";
import { PortalNotFound } from "@/features/portal/StatePage";
import { InviteCard } from "@/features/referrals/InviteCard";
import { OwnFeedback } from "@/features/reviews/OwnFeedback";
import { rateFromQuery } from "@/features/reviews/rate-query";
import { RateVisit } from "@/features/reviews/RateVisit";
import { MemberShopPage } from "@/features/shop/MemberShopPage";
import { receiptRow } from "@/features/shop/view";
import { vaultView } from "@/features/vault/view";
import { londonYearMonth } from "@/lib/age";
import { parseShopId } from "@/lib/brand";
import { countryInText, phoneHomeOf } from "@/lib/countries";
import { activeChips } from "@/lib/feedback";
import { MARKETING_CONSENT_VERSION, marketingConsentParts } from "@/lib/marketing-consent";
import { requireCustomer } from "@/server/authz";
import { decideMarketCustomer } from "@/server/authz/policies";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { env } from "@/server/env";
import { gateCustomerRoute } from "@/server/portal/gate";
import { readOwnFeedback } from "@/server/repos/feedback";
import { listOwnOffersPromptShops } from "@/server/repos/memberships";
import { readOwnOpenRequest } from "@/server/repos/point-requests";
import { ownMemberCard } from "@/server/repos/profiles";
import { readOwnReceipts } from "@/server/repos/receipts";
import { readOwnReferralCode, readReferralBonus } from "@/server/repos/referrals";
import { readOwnVault } from "@/server/repos/vault";
import { readSetting } from "@/server/services/content-settings";
import { joinAsks } from "@/server/services/join";
import { loadSavedIds, loadShopOffers } from "@/server/services/offers-feed";
import { reviewHelpFor } from "@/server/services/review-help";
import { loadShopLandingFor } from "@/server/services/shop-landing";
import { readJoinableShop, readPageShop, shopPageTitle } from "@/server/services/shop-page";
import type { Metadata } from "next";

/**
 * The customer's shop page `/shops/[id]` (screen 4, P1-09). A current member gets the full page. A signed-in
 * non-member (never joined, or left) of a shop that is taking members gets its public sections with the join
 * CTA instead of the member sections (DECISIONS 19 Nov). Everyone else (a malformed or unknown id, a pending,
 * suspended or closed shop they aren't in) gets the same not-found page. Rendered here, not thrown: a
 * `notFound()` after the loading fallback has streamed is React error #419 in the browser (DECISIONS 19 Nov).
 * `?welcome=1` (set by the join sheet) shows the first-join welcome once (`JoinWelcome` takes it out of the address); it only changes copy on the
 * caller's own page. `?rate=1` or `?rate=<one of the caller's receipts listed here>` opens the review sheet (`rateFromQuery`).
 * The shop's public profile comes from the cached landing data (60 s), as on `/s/[code]`.
 */
type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The gate, the id and the customer's scope, once per request: the title and the page share it and its reads. */
const openShop = cache(async (id: string) => {
  const principal = await gateCustomerRoute("/shops/[id]");
  const shopId = parseShopId(id);
  return shopId ? { principal, shopId, scope: await requireCustomer(principal) } : null;
});

/** The tab carries the shop's name only where the page shows the shop (W6); otherwise the plain "Shop". */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  let name: string | null = null;
  try {
    const opened = await openShop(id);
    if (opened) name = await shopPageTitle(opened.scope, opened.shopId);
  } catch {
    // Signed out, refused or a failed read: the page answers it (it awaits the same promises).
  }
  return { title: name ?? "Shop", robots: { index: false, follow: false } };
}

export default async function ShopPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  await gateCustomerRoute("/shops/[id]");
  const { id } = await params;
  const opened = await openShop(id);
  if (!opened) return <PortalNotFound portal="customer" />;
  const { principal, shopId, scope } = opened;
  const now = new Date();
  const [shop, member, vault, open, receipts, offerCards, feedback] = await Promise.all([
    readPageShop(scope, shopId),
    ownMemberCard(scope),
    readOwnVault(scope, shopId),
    readOwnOpenRequest(scope, shopId),
    readOwnReceipts(scope, shopId),
    loadShopOffers(scope, shopId, now),
    readOwnFeedback(scope, shopId),
  ]);
  const offers =
    offerCards.length > 0 ? (
      <ShopOffers offers={offerCards} savedIds={await loadSavedIds(scope, offerCards)} now={now} />
    ) : null;

  if (shop) {
    if (!member) return <PortalNotFound portal="customer" />;
    const [landing, referralBonus, inviteCode, askOffers] = await Promise.all([
      loadShopLandingFor(scope, shop.shopCode),
      readReferralBonus(scope, shopId),
      readOwnReferralCode(scope, shopId),
      listOwnOffersPromptShops(scope, { limit: 1, shopId }),
    ]);
    const vaultData = vault ? vaultView(vault, now) : null;
    // P1-11: the button shows where the server would take a request (live shop, programme in force); an open
    // request shows its pending state wherever it is, until it is decided, expires or the member leaves.
    const takesRequests = landing.kind === "live" && vaultData !== null;
    const openView =
      open && (open.status === "pending" || open.status === "awaiting_owner")
        ? { status: open.status, requestedAt: open.requestedAt.toISOString() }
        : null;
    const query = await searchParams;
    const rate = rateFromQuery(
      query.rate,
      receipts.map((r) => r.id),
    );
    const reviewHelp = await reviewHelpFor(scope, shopId);
    return (
      <MemberShopPage
        shop={{ shopId, name: shop.name, logoUrl: shop.logoUrl, muted: shop.muted }}
        details={landing.kind === "live" ? landing : null}
        availability={landing.kind === "gone" ? landing.status : "live"}
        member={member}
        vault={vaultData}
        welcome={query.welcome === "1"}
        request={
          openView || takesRequests
            ? { open: openView, userId: scope.userId, country: shop.country }
            : null
        }
        receipts={receipts.map(receiptRow)}
        offers={offers}
        rate={
          landing.kind === "live" ? (
            <RateVisit
              shop={{ id: shopId, name: shop.name, placeId: landing.shop.googlePlaceId }}
              chipList={activeChips(await readSetting("review_chips"))}
              userId={scope.userId}
              aiHelp={reviewHelp === "on"}
              askAge={
                // A shop's or admin's own account can't answer the question (P4-03), so it isn't asked.
                reviewHelp === "ask-age" && decideMarketCustomer(principal).ok
                  ? londonYearMonth(now)
                  : null
              }
              autoOpen={rate !== null}
              autoReceiptId={rate?.receiptId ?? null}
            />
          ) : null
        }
        feedback={
          feedback.length > 0 ? (
            <OwnFeedback shopName={shop.name} rows={feedback} country={shop.country} />
          ) : null
        }
        offersPrompt={
          <>
            {/* fix-qa-1212 Customer 6: a live shop's member who hasn't opted in gets the one-tap consent card,
                but not straight after joining (`justJoined`): the join sheet has just asked. */}
            {landing.kind === "live" && askOffers.length > 0 ? (
              <ShopOffersPrompt
                shopId={shopId}
                shopName={shop.name}
                justJoined={query.welcome === "1"}
                consent={{
                  version: MARKETING_CONSENT_VERSION,
                  ...marketingConsentParts(shop.name),
                }}
              />
            ) : null}
            {/* After a yes: "Turn on notifications", where the card was. */}
            <LazyPushExplainer />
          </>
        }
        invite={
          <>
            {/* P3-11: while the shop is live and has referrals on. */}
            {landing.kind === "live" && referralBonus !== null ? (
              <InviteCard
                shopId={shopId}
                shopName={shop.name}
                shopCode={shop.shopCode}
                origin={env().APP_URL}
                bonusGold={referralBonus}
                code={inviteCode}
              />
            ) : null}
          </>
        }
        now={now}
      />
    );
  }

  const joinable = await readJoinableShop(scope, shopId);
  if (!joinable) return <PortalNotFound portal="customer" />;
  const { code, landing } = joinable;
  const name = landing.shop.name;
  // DI-02: null (UK numbers only, today's words) unless another country is on (IC-1).
  const [countries, asks] = await Promise.all([
    shopCountriesForRequest(),
    joinAsks(scope, { id: shopId, country: landing.shop.country }),
  ]);
  const phoneHome =
    countries.length > 1 ? countryInText(phoneHomeOf(landing.shop.country, countries)) : null;
  return (
    <MemberShopPage
      shop={{ shopId, name, logoUrl: landing.shop.logoUrl, muted: false }}
      details={landing}
      member={null}
      vault={null}
      welcome={false}
      offers={offers}
      join={
        <JoinCta
          shopCode={code}
          shopName={name}
          asks={asks}
          today={londonYearMonth(now)}
          phoneHome={phoneHome}
          consent={{
            version: MARKETING_CONSENT_VERSION,
            ...marketingConsentParts(name),
            shopName: name,
          }}
          autoOpen={false}
        />
      }
      now={now}
    />
  );
}
