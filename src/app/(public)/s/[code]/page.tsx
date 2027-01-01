import { Store } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { after, connection } from "next/server";
import { cache } from "react";
import {
  GildedGate,
  GildedGateMorph,
  gateTimelineFor,
  gateVars,
} from "@/components/motion/GildedGate";
import { buttonClasses } from "@/components/ui/button-classes";
import { JoinCta } from "@/features/join/JoinCta";
import { LandingFooter, ShopLanding } from "@/features/landing/ShopLanding";
import { areaLine } from "@/features/landing/view";
import { TodaysOffer } from "@/features/offers-feed/TodaysOffer";
import { StandaloneStatePage } from "@/features/portal/StateBody";
import { RateVisit } from "@/features/reviews/RateVisit";
import { londonYearMonth } from "@/lib/age";
import { normaliseShopCode } from "@/lib/code-format";
import { countryInText, phoneHomeOf } from "@/lib/countries";
import { activeChips } from "@/lib/feedback";
import type { JoinAsks } from "@/lib/join-asks";
import { MARKETING_CONSENT_VERSION, marketingConsentParts } from "@/lib/marketing-consent";
import { gateEntrySource } from "@/lib/motion/gilded-gate";
import { inviteRef, landingJoinPath } from "@/lib/referral-invite";
import { requireCustomer } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { CustomerScope } from "@/server/authz/scope";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { env } from "@/server/env";
import { closeToVisitors, visitorShutOut } from "@/server/portal/closed";
import { isOwnMember } from "@/server/repos/memberships";
import { isReviewer } from "@/server/repos/review-wall";
import type { ShopLandingData } from "@/server/repos/shops";
import { readSetting } from "@/server/services/content-settings";
import { isEnabledForRequest } from "@/server/services/flags-request";
import { joinAsks } from "@/server/services/join";
import { loadTodaysOffer } from "@/server/services/offers-feed";
import { noteNfcArrival } from "@/server/services/shop-kit";
import { loadShopLandingFor } from "@/server/services/shop-landing";
import type { Metadata } from "next";

/**
 * Shop landing `/s/[code]` (P1-02, PRODUCT §3, DESIGN §15 screen 1). Rendered per request with the nonce CSP
 * (ARCHITECTURE §5); the proxy has already applied the per-IP lookup limit and `Cache-Control: private,
 * no-store`. Public shop data comes from redis-cache (60 s); whether the visitor is a member is read here,
 * per request, and never cached. `?src=qr|nfc|code` is for analytics and the entry animation only: `qr`/`nfc`
 * render the Gilded Gate (P1-03), which plays once per shop per browser session. `?ref=` is a member's invite code
 * (P3-11), carried through sign-in to the join sheet.
 */
type Params = Promise<{ code: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Who is looking, read once per request for the tab title and the page; null when signed out. */
const viewerScope = cache(async (): Promise<CustomerScope | null> => {
  const principal = await currentPrincipal();
  return principal ? requireCustomer(principal) : null;
});

async function landing(raw: string): Promise<{ code: string | null; data: ShopLandingData }> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return { code: null, data: { kind: "none" } }; // a malformed escape is just an unknown code
  }
  const code = normaliseShopCode(decoded);
  return { code, data: code ? await loadShopLandingFor(viewerScope, code) : { kind: "none" } };
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  await connection();
  if (await visitorShutOut()) return { title: "Open by invitation", robots: { index: false } };
  const { code, data } = await landing((await params).code);
  if (!code || data.kind === "none") return { title: "Shop not found", robots: { index: false } };
  if (data.kind === "gone") return { title: data.name, robots: { index: false, follow: false } };
  const { shop } = data;
  const url = `${env().APP_URL}/s/${code}`;
  const description =
    shop.description?.slice(0, 160) ??
    `Collect gold and unlock rewards at ${shop.name} with Moz Rewards.`;
  return {
    title: shop.name,
    description,
    alternates: { canonical: url },
    openGraph: {
      title: shop.name,
      description,
      url,
      type: "website",
      ...(shop.coverUrl ? { images: [{ url: shop.coverUrl }] } : {}),
    },
  };
}

/** W3: this address again, for the closed page's sign-in link: the code as typed, how it was scanned, the invite. */
function wayBack(rawCode: string, query: Awaited<SearchParams>): string {
  const kept = new URLSearchParams();
  const src = gateEntrySource(query.src);
  const ref = inviteRef(query.ref);
  if (src) kept.set("src", src);
  if (ref) kept.set("ref", ref);
  return `/s/${rawCode}${kept.size > 0 ? `?${kept.toString()}` : ""}`;
}

type Visitor =
  | { kind: "signed-out" }
  | { kind: "member" }
  /** Signed in, not a member (never joined, or left): the join sheet, with what it must ask (IC-4). */
  | { kind: "joining"; asks: JoinAsks };

/**
 * Who is looking (P1-04, C-52), read per request and never cached. Any signed-in account may join as a
 * customer (PRODUCT §2), staff and admins included.
 */
async function visitorState(shop: { id: string; country: string }): Promise<Visitor> {
  const scope = await viewerScope();
  if (!scope) return { kind: "signed-out" };
  if (await isOwnMember(scope, shop.id)) return { kind: "member" };
  return { kind: "joining", asks: await joinAsks(scope, shop) };
}

export default async function ShopLandingPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  await connection();
  const query = await searchParams;
  await closeToVisitors(wayBack((await params).code, query));
  const { code, data } = await landing((await params).code);
  if (!code || data.kind === "none") notFound();

  if (data.kind === "gone") {
    const suspended = data.status === "suspended";
    return (
      <>
        <StandaloneStatePage
          as="main"
          page={suspended ? "shop-suspended" : "shop-closed"}
          icon={Store}
          title={suspended ? `${data.name} is taking a break` : data.name}
          message={
            suspended
              ? "This shop isn't collecting points on Moz Rewards right now. Please check back soon."
              : "This shop is no longer on Moz Rewards."
          }
          action={{ href: "/wallet", label: "Go to my wallet" }}
        />
        <LandingFooter />
      </>
    );
  }

  // P2-06: a visit from the counter's NFC tag stamps the tag's "last arrival" date, after the response.
  if (query.src === "nfc") {
    const shopId = data.shop.id;
    after(() => noteNfcArrival(shopId));
  }
  const visitor = await visitorState(data.shop);
  const shopPage = `/shops/${data.shop.id}`;
  // Back from sign-in (`returnTo=/s/{code}?join=1`) as an existing member: straight to the shop page.
  if (visitor.kind === "member" && query.join === "1") redirect(shopPage);
  // P3-11: an invite link (`?ref=`) is kept through sign-in and the join sheet; only a first join uses it.
  const ref = inviteRef(query.ref);
  // DI-02: null (UK numbers only, today's words) unless another country is on (IC-1).
  const countries = await shopCountriesForRequest();
  const phoneHome =
    countries.length > 1 ? countryInText(phoneHomeOf(data.shop.country, countries)) : null;
  const ctaClass = buttonClasses({ size: 54, block: true });
  const collect =
    visitor.kind === "signed-out" ? (
      <Link
        href={`/sign-in?returnTo=${encodeURIComponent(landingJoinPath(code, ref))}`}
        className={ctaClass}
        data-testid="landing-collect"
      >
        Collect points
      </Link>
    ) : visitor.kind === "member" ? (
      <Link href={shopPage} className={ctaClass} data-testid="landing-collect">
        Collect points
      </Link>
    ) : (
      <JoinCta
        shopCode={code}
        shopName={data.shop.name}
        asks={visitor.asks}
        today={londonYearMonth(new Date())}
        phoneHome={phoneHome}
        referralCode={ref}
        consent={{
          version: MARKETING_CONSENT_VERSION,
          ...marketingConsentParts(data.shop.name),
          shopName: data.shop.name,
        }}
        autoOpen={query.join === "1"}
      />
    );
  const now = new Date();
  const scope = await viewerScope();
  const offer = await loadTodaysOffer(data.shop.id, now, scope && isReviewer(scope) ? scope : null);
  const gate = gateEntrySource(query.src);
  // fix-qa-1212 Visitor 2: the game needs an account (PRODUCT §12): signed out → sign-in, then the game for this
  // shop. Hidden while the game is paused, like the Wallet's card.
  const gamePath = `/game?shop=${data.shop.id}`;
  const gameHref = (await isEnabledForRequest("game_paused"))
    ? null
    : visitor.kind === "signed-out"
      ? `/sign-in?returnTo=${encodeURIComponent(gamePath)}`
      : gamePath;
  const page = (
    <ShopLanding
      data={data}
      collect={collect}
      member={visitor.kind === "member"}
      now={now}
      offer={offer ? <TodaysOffer offer={offer} /> : null}
      rateHref={`${shopPage}?rate=1`}
      rate={
        // fix-qa-1212 Visitor 1: a visitor rates and posts on Google without an account; sending it to the shop
        // privately (and review help, 18+ members only) goes through sign-in, back to the shop page's sheet.
        visitor.kind === "signed-out" ? (
          <RateVisit
            trigger="button"
            shop={{ id: data.shop.id, name: data.shop.name, placeId: data.shop.googlePlaceId }}
            chipList={activeChips(await readSetting("review_chips"))}
            userId={null}
            aiHelp={false}
            autoOpen={false}
            visitorSignIn={`/sign-in?returnTo=${encodeURIComponent(`${shopPage}?rate=1`)}`}
          />
        ) : null
      }
      gameHref={gameHref}
    />
  );
  if (!gate) return page;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const timeline = gateTimelineFor(data.shop.name);
  // The wrapper carries the per-name timeline to the gate and to the page content that rises at the hand-off.
  return (
    <div className="contents" style={gateVars(timeline)}>
      <GildedGate
        code={code}
        name={data.shop.name}
        sub={areaLine(data.shop.category, data.shop.town)}
        logoUrl={data.shop.logoUrl}
        coverUrl={data.shop.coverUrl}
        timeline={timeline}
        nonce={nonce}
      />
      {page}
      <GildedGateMorph timeline={timeline} nonce={nonce} />
    </div>
  );
}
