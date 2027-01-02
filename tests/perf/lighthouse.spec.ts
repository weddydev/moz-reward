import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { chromium, type APIRequestContext, type Browser } from "@playwright/test";
import {
  CUSTOMER_BUDGET,
  INSTALL_BUDGET,
  LANDING_BUDGET,
  evaluateBudget,
  formatVerdict,
  htmlScriptUrls,
  type Budget,
  type Metrics,
} from "../../scripts/lib/lighthouse-budgets";
import { canEmulate, hostCpuScore, median, throttleRate } from "../e2e/support/cpu-throttle";
import { clientHeaders, expect, test, testApiHeaders } from "../e2e/support/test";

// Lighthouse CI (TESTING §4, DESIGN §12): mobile, throttled, against the production build.
// Runs only in the `lighthouse` Playwright project (`pnpm test:lighthouse`, part of `pnpm gate:phase`).
// Each route: set up its data, audit it LCP_RUNS times, write the median run's report to .artifacts/lighthouse/,
// assert the budget (≤ 15% over is a judgment: it passes only for a metric the route lists in `judgment` with its
// DECISIONS entry; more than 15% over always fails, CLAUDE.md §3).
//
// Throttling (P2-16, KI-86, DECISIONS 6 Dec): `devtools` (the page really loads over a slow-4G link on a slowed
// CPU), not `simulate`: lantern's LCP estimate was bimodal on the same build (1 s or 3–4.7 s, by whether script
// requests started before the server-rendered LCP paint), and /offers read 3.61 s in every simulated run against
// ~2 s measured. The CPU slowdown is calibrated like the E2E throttle (tests/e2e/support/cpu-throttle.ts), so 4× is
// the reference device's 4× on every laptop; LCP is the median of LCP_RUNS runs, CLS the worst.

const OUT = path.join(".artifacts", "lighthouse");

/** Runs per route; the median LCP decides (one slow load on a shared laptop no longer does). */
const LCP_RUNS = 3;

/**
 * Lighthouse's own mobile "slow 4G" values for `devtools` throttling (its `throttling.mobileSlow4G`), set
 * explicitly (ENGINEERING §14); only the CPU slowdown is calibrated per host.
 */
const SLOW_4G = {
  rttMs: 150,
  throughputKbps: 1638.4,
  requestLatencyMs: 150 * 3.75,
  downloadThroughputKbps: 1638.4 * 0.9,
  uploadThroughputKbps: 750 * 0.9,
} as const;

type Route = {
  name: string;
  /** The task that added the route (test title tag). */
  task: string;
  budget: Budget;
  /** Creates the route's data and returns its path, plus request headers (a session cookie) when signed in. */
  setup: (
    request: APIRequestContext,
  ) => Promise<{ path: string; headers?: Record<string, string> }>;
  /** Metrics accepted in the judgment zone (≤ 15% over), each with the DECISIONS entry that accepts it. */
  judgment?: Partial<Record<keyof Metrics, string>>;
  /**
   * A ceiling the human accepted above the judgment zone (C-91, 27 Nov): passes up to `max`, so the route can't
   * grow past what was accepted; `by` names the DECISIONS entry.
   */
  accepted?: Partial<Record<keyof Metrics, { max: number; by: string }>>;
  /**
   * An on-demand chunk the route fetches after load (not initial JS) with its own DESIGN §12 budget: the scripts
   * fetched after the HTML's own whose body contains `marker` (a string only that chunk ships), gzip-summed.
   */
  lazyChunk?: { name: string; marker: string; maxGzipBytes: number };
};

/** DESIGN §12: the game chunk (gzip), loaded on demand. */
const GAME_CHUNK_GZIP_BYTES = 40 * 1024;

/** P5-08 (human, 16 Dec 2026): the six routes with a human ceiling, held at the step C measured size (one-off, this
 * case only; routes without a ceiling still follow the 15% judgment zone). Earlier ceilings on these routes: C-91
 * (27 Nov, landing 162), H-87 (8 Dec, offers 200, wallet-50 202.5, shop-page 228.5, dashboard 202), P3-14 (8 Dec,
 * offer detail 204); see DECISIONS. */
const P508 = "DECISIONS 2026-12-16 P5-08 initial JS ceilings raised (human)";
const P508_D = "DECISIONS 2026-12-16 P5-08 step D ceilings for the remaining routes (human)";
/** Initial-JS ceilings (KB gzip) the human accepted after step D's trims (16 Dec), at the measured size. */
const P508_D_CEILINGS: Readonly<Record<string, number>> = {
  scan: 195.7,
  "notifications-settings": 195.9,
  "listing-detail": 196.7,
  game: 196.9,
  "market-home": 198.2,
  "offers-saved": 199.3,
  "market-seller": 202.1,
  vault: 203.7,
  "market-sell": 208.6,
  "market-sell-edit": 208.6,
  "market-appeal": 211.4,
  "market-mine": 213.3,
  me: 213.5,
  "me-privacy-delete": 215.6,
  "me-profile": 215.8,
  "dashboard-offers": 199.1,
  "dashboard-customers": 200.5,
  "dashboard-scan": 209.5,
  "dashboard-requests": 214.2,
  "me-security": 195.2,
  "me-privacy-complaint": 195.0,
};

/**
 * Ceilings the human accepted after the P5-07 rebase (16 Dec, "accept this one also"): P5-07's passkey step-up
 * provider in the shop layout, left after the on-demand passkey client; `/me` only re-states its 213.5 at the
 * measured bytes (213.53, unchanged). Rounded up to 0.1 KB so the measured size itself passes. Overrides P508_D.
 */
const P508_R = "DECISIONS 2026-12-16 P5-08 ceilings after the P5-07 rebase (human)";
const P508_R_CEILINGS: Readonly<Record<string, number>> = {
  dashboard: 207.0,
  "dashboard-scan": 209.7,
  "dashboard-offers": 199.3,
  "dashboard-customers": 201.1,
  me: 213.6,
};

/** Two dashboard pages about 1% over after the countries (human talha.syed, 29 Dec). Overrides both lists above. */
const IC_ACCEPTED = "DECISIONS 2026-12-29 Two dashboard pages 1% over (human)";
const IC_CEILINGS: Readonly<Record<string, number>> = {
  dashboard: 208.7,
  "dashboard-requests": 215.5,
};

/** The shop's Scan page, 0.8 KB over after the last release before the phase gate (human talha.syed, 2 Jan). Overrides the lists above. */
const P514_ACCEPTED = "DECISIONS 2027-01-02 The Scan page 0.4% over (human)";
const P514_CEILINGS: Readonly<Record<string, number>> = { "dashboard-scan": 211 };

/** Routes inside the 15% judgment zone on initial JS (CLAUDE.md §3: Claude's call, one DECISIONS line). */
const P508_JUDGMENT_BY = "DECISIONS 2026-12-16 P5-08 judgment-zone routes";
/** DI-06: the install pages' initial JS, over the 140 KB band by the shared shell (~140 KB on its own). */
const DI06_JUDGMENT_BY = "DECISIONS 2026-12-22 DI-06 initial JS";
const P508_JUDGMENT: ReadonlySet<string> = new Set([
  "sign-in",
  "offline",
  "notifications",
  "game-leaderboard",
  "me-privacy",
  "dashboard-analytics",
]);

const MARKET_ITEMS = [
  ["Road bike 54 cm", 12_000, "sports"],
  ["PlayStation 5", 32_000, "electronics"],
  ["3-seater sofa", 0, "home"],
  ["Children's books, 20 titles", 850, "books"],
  ["iPhone 15, 128 GB", 69_900, "mobiles"],
  ["Oak dining table", 9_500, "home"],
] as const;

/** One seller's live Market listings (the `market-listings` test hook); their ids, newest last. */
async function seedListings(request: APIRequestContext, count: number): Promise<string[]> {
  return (await seedListingsFor(request, undefined, count)).ids;
}

/** Live Market listings for one seller (a given customer, or a new "Aisha Khan"); the seller's code and the ids. */
async function seedListingsFor(
  request: APIRequestContext,
  sellerUserId: string | undefined,
  count: number,
): Promise<{ sellerCode: string; ids: string[] }> {
  const listings = Array.from({ length: count }, (_, i) => {
    const [title, pricePence, category] = MARKET_ITEMS[i % MARKET_ITEMS.length] ?? MARKET_ITEMS[0];
    return { title: `${title} ${String(i + 1)}`, pricePence, category };
  });
  const res = await request.post("/api/test/market-listings", {
    data: { sellerName: "Aisha Khan", ...(sellerUserId && { sellerUserId }), listings },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { sellerCode: string; ids: string[] };
}

/** The `session` test hook's cookie header (every `Set-Cookie`, name=value only). */
async function signIn(
  request: APIRequestContext,
  data: { role: "customer" } | { role: "owner"; shopId: string },
): Promise<{ userId: string; cookie: string }> {
  const session = await request.post("/api/test/session", { data, headers: testApiHeaders() });
  expect(session.ok()).toBe(true);
  const { userId } = (await session.json()) as { userId: string };
  const cookie = session
    .headersArray()
    .filter((h) => h.name.toLowerCase() === "set-cookie")
    .map((h) => h.value.split(";")[0])
    .join("; ");
  expect(cookie).not.toBe("");
  return { userId, cookie };
}

/** A shop through the `shop` test hook; its id and code. */
async function seedShop(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ shopId: string; shopCode: string }> {
  const res = await request.post("/api/test/shop", {
    data: { status: "active", name: "Brew & Bloom Café", details: true, ...data },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

/** P5-08: a signed-in customer page with no data of its own beyond one joined shop (the shell's real state). */
function customerPage(name: string, routePath: string): Route {
  return {
    name,
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { userId, cookie } = await signIn(request, { role: "customer" });
      await seedShop(request, { programme: "sample", memberUserId: userId });
      return { path: routePath, headers: { cookie } };
    },
  };
}

/** P5-08: a public page, signed out, no data. */
function publicPage(name: string, routePath: string, budget: Budget = CUSTOMER_BUDGET): Route {
  return { name, task: "P5-08", budget, setup: () => Promise.resolve({ path: routePath }) };
}

/** P5-08: a key dashboard page (plan decision 4), the owner of a shop with the sample programme and three members,
 * each with an open request. */
function dashboardPage(name: string, routePath: string): Route {
  return {
    name,
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { shopId } = await seedShop(request, { programme: "sample", openRequests: 3 });
      const { cookie } = await signIn(request, { role: "owner", shopId });
      return { path: routePath, headers: { cookie } };
    },
  };
}

const ROUTES: Route[] = [
  {
    // P2-08: the public registration page (DESIGN §15 screen 14) on the customer-route budget; no data to set up.
    name: "join",
    task: "P2-08",
    budget: CUSTOMER_BUDGET,
    judgment: { jsGzipBytes: "DECISIONS 2027-01-02 join initial JS" },
    setup: () => Promise.resolve({ path: "/join" }),
  },
  {
    // P3-05: the public offers feed (DESIGN §15 screen 7), a full first page of offers.
    name: "offers",
    task: "P3-05",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const shop = await request.post("/api/test/shop", {
        data: { status: "active", name: "Brew & Bloom Café", details: true },
        headers: testApiHeaders(),
      });
      expect(shop.ok()).toBe(true);
      const { shopId } = (await shop.json()) as { shopId: string };
      const res = await request.post("/api/test/offers", {
        data: {
          shopId,
          offers: Array.from({ length: 20 }, (_, i) => ({
            title: `Offer ${String(i + 1)}`,
            kind: i === 0 ? "daily_drop" : "shop",
          })),
        },
        headers: testApiHeaders(),
      });
      expect(res.ok()).toBe(true);
      return { path: "/offers" };
    },
    judgment: { jsGzipBytes: "DECISIONS 2026-12-04 P3-05 offers feed JS" },
    accepted: { jsGzipBytes: { max: 203.1 * 1024, by: P508 } },
  },
  {
    name: "landing",
    task: "P1-02",
    budget: LANDING_BUDGET,
    setup: async (request) => {
      const res = await request.post("/api/test/shop", {
        data: { status: "active", name: "Brew & Bloom Café", details: true },
        headers: testApiHeaders(),
      });
      expect(res.ok()).toBe(true);
      const { shopCode } = (await res.json()) as { shopCode: string };
      return { path: `/s/${shopCode}?src=qr` };
    },
    // Next 16 + React 19's own runtime is ~131 KB gzip, over the 130 KB landing budget by itself.
    judgment: { jsGzipBytes: "DECISIONS 2026-11-17 landing JS" },
    accepted: { jsGzipBytes: { max: 171.4 * 1024, by: P508 } },
  },
  {
    // P1-07 edge case: 50 memberships stay within the LCP budget (one fixed-count read, server-rendered list).
    name: "wallet-50",
    task: "P1-07",
    budget: CUSTOMER_BUDGET,
    accepted: { jsGzipBytes: { max: 205 * 1024, by: P508 } },
    setup: async (request) => {
      const session = await request.post("/api/test/session", {
        data: { role: "customer" },
        headers: testApiHeaders(),
      });
      expect(session.ok()).toBe(true);
      const { userId } = (await session.json()) as { userId: string };
      const cookie = session
        .headersArray()
        .filter((h) => h.name.toLowerCase() === "set-cookie")
        .map((h) => h.value.split(";")[0])
        .join("; ");
      expect(cookie).not.toBe("");
      for (let i = 0; i < 50; i++) {
        const res = await request.post("/api/test/shop", {
          data: {
            status: "active",
            name: `Wallet Shop ${String(i + 1)}`,
            details: true,
            programme: true,
            memberUserId: userId,
            member: { purchaseCount: i % 7, progressGold: (i * 37) % 1000, ingotsCompleted: i % 3 },
          },
          headers: testApiHeaders(),
        });
        expect(res.ok()).toBe(true);
      }
      return { path: "/wallet", headers: { cookie } };
    },
  },
  {
    // P4-06: Stack the Gold's start screen (signed in, two joined shops in the picker); the engine is its own chunk,
    // fetched at idle, so it isn't initial JS.
    name: "game",
    task: "P4-06",
    budget: CUSTOMER_BUDGET,
    judgment: {
      jsGzipBytes: "DECISIONS 2026-12-10 P4-06 game route initial JS in the judgment zone",
    },
    // P4-10 criterion 6: the engine (`StackGame`, fetched at idle) within the game chunk budget.
    lazyChunk: { name: "game engine", marker: "game-canvas", maxGzipBytes: GAME_CHUNK_GZIP_BYTES },
    setup: async (request) => {
      const session = await request.post("/api/test/session", {
        data: { role: "customer" },
        headers: testApiHeaders(),
      });
      expect(session.ok()).toBe(true);
      const { userId } = (await session.json()) as { userId: string };
      const cookie = session
        .headersArray()
        .filter((h) => h.name.toLowerCase() === "set-cookie")
        .map((h) => h.value.split(";")[0])
        .join("; ");
      for (const name of ["Game Café", "Game Bakery"]) {
        const res = await request.post("/api/test/shop", {
          data: { status: "active", name, memberUserId: userId },
          headers: testApiHeaders(),
        });
        expect(res.ok()).toBe(true);
      }
      return { path: "/game", headers: { cookie } };
    },
  },
  {
    // P4-10 criterion 6: the Market home (DESIGN §15 screen 10's list), signed out, with a seller's 12 live listings
    // across the categories (the first page of the feed; the test build has the `marketplace` flag on).
    name: "market-home",
    task: "P4-10",
    budget: CUSTOMER_BUDGET,
    judgment: { jsGzipBytes: "DECISIONS 2026-12-14 P4-10 criterion 6 Market initial JS" },
    setup: async (request) => {
      await seedListings(request, 12);
      return { path: "/market" };
    },
  },
  {
    // P4-10 criterion 6: one listing's page (screen 10), signed out: the seller card, safety line and Reveal button.
    name: "listing-detail",
    task: "P4-10",
    budget: CUSTOMER_BUDGET,
    judgment: { jsGzipBytes: "DECISIONS 2026-12-14 P4-10 criterion 6 Market initial JS" },
    setup: async (request) => {
      const ids = await seedListings(request, 3);
      return { path: `/market/${ids[0] ?? ""}` };
    },
  },
  {
    // P3-14 criterion 7: an offer's detail page (DESIGN §15 screen 8), signed out, with the shop's other offers below.
    // The rate sheet opens on the member's shop page, audited as `shop-page` (its sheet loads when it opens).
    name: "offer-detail",
    task: "P3-14",
    budget: CUSTOMER_BUDGET,
    accepted: { jsGzipBytes: { max: 211.5 * 1024, by: P508 } },
    setup: async (request) => {
      const shop = await request.post("/api/test/shop", {
        data: { status: "active", name: "Brew & Bloom Café", details: true },
        headers: testApiHeaders(),
      });
      expect(shop.ok()).toBe(true);
      const { shopId } = (await shop.json()) as { shopId: string };
      const res = await request.post("/api/test/offers", {
        data: {
          shopId,
          offers: Array.from({ length: 4 }, (_, i) => ({
            title: `Offer ${String(i + 1)}`,
            kind: i === 0 ? "daily_drop" : "shop",
          })),
        },
        headers: testApiHeaders(),
      });
      expect(res.ok()).toBe(true);
      const { ids } = (await res.json()) as { ids: string[] };
      return { path: `/offers/${ids[0] ?? ""}` };
    },
  },
  {
    // P1-18 AC6 (C-91): a member's shop page (header, Gold Vault, rewards ready, history with receipts).
    name: "shop-page",
    task: "P1-18",
    budget: CUSTOMER_BUDGET,
    accepted: { jsGzipBytes: { max: 236 * 1024, by: P508 } },
    setup: async (request) => {
      const session = await request.post("/api/test/session", {
        data: { role: "customer" },
        headers: testApiHeaders(),
      });
      expect(session.ok()).toBe(true);
      const { userId } = (await session.json()) as { userId: string };
      const cookie = session
        .headersArray()
        .filter((h) => h.name.toLowerCase() === "set-cookie")
        .map((h) => h.value.split(";")[0])
        .join("; ");
      expect(cookie).not.toBe("");
      const res = await request.post("/api/test/shop", {
        data: {
          status: "active",
          name: "Brew & Bloom Café",
          details: true,
          programme: "sample",
          memberUserId: userId,
          member: { purchaseCount: 3, progressGold: 720 },
          visits: 3,
        },
        headers: testApiHeaders(),
      });
      expect(res.ok()).toBe(true);
      const { shopId } = (await res.json()) as { shopId: string };
      return { path: `/shops/${shopId}`, headers: { cookie } };
    },
  },
  {
    // P2-16 AC7: the shop owner's dashboard home (Overview, DESIGN §15 screen 13), on the customer-route budget.
    name: "dashboard",
    task: "P2-16",
    budget: CUSTOMER_BUDGET,
    accepted: { jsGzipBytes: { max: 206.8 * 1024, by: P508 } },
    setup: async (request) => {
      const res = await request.post("/api/test/shop", {
        data: { status: "active", name: "Brew & Bloom Café", details: true, programme: "sample" },
        headers: testApiHeaders(),
      });
      expect(res.ok()).toBe(true);
      const { shopId } = (await res.json()) as { shopId: string };
      const session = await request.post("/api/test/session", {
        data: { role: "owner", shopId },
        headers: testApiHeaders(),
      });
      expect(session.ok()).toBe(true);
      const cookie = session
        .headersArray()
        .filter((h) => h.name.toLowerCase() === "set-cookie")
        .map((h) => h.value.split(";")[0])
        .join("; ");
      expect(cookie).not.toBe("");
      return { path: "/dashboard", headers: { cookie } };
    },
  },
  // P5-08 criterion 3: every other customer route (every page of `(customer)/(pages)`) and the public pages a
  // visitor reaches by link (plan decision 4), then the key dashboard routes.
  publicPage("home", "/"),
  publicPage("sign-in", "/sign-in"),
  publicPage("help", "/help"),
  publicPage("legal", "/legal/cookie-notice"),
  publicPage("offline", "/offline"),
  // DI-06 criterion 6: the two install pages (signed out, no data), on the shop-landing band.
  {
    name: "install",
    task: "DI-06",
    budget: INSTALL_BUDGET,
    judgment: { jsGzipBytes: DI06_JUDGMENT_BY },
    setup: () => Promise.resolve({ path: "/install" }),
  },
  {
    name: "install-shops",
    task: "DI-06",
    budget: INSTALL_BUDGET,
    judgment: { jsGzipBytes: DI06_JUDGMENT_BY },
    setup: () => Promise.resolve({ path: "/install/shops" }),
  },
  customerPage("me", "/me"),
  customerPage("me-profile", "/me/profile"),
  customerPage("me-security", "/me/security"),
  customerPage("me-privacy", "/me/privacy"),
  customerPage("me-privacy-complaint", "/me/privacy/complaint"),
  customerPage("me-privacy-delete", "/me/privacy/delete"),
  customerPage("notifications", "/notifications"),
  customerPage("notifications-settings", "/notifications/settings"),
  customerPage("offers-saved", "/offers/saved"),
  customerPage("scan", "/scan"),
  customerPage("game-leaderboard", "/game/leaderboard"),
  {
    // The member's Gold Vault at one shop (screen 5): the sample programme, progress part-way, three visits.
    name: "vault",
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { userId, cookie } = await signIn(request, { role: "customer" });
      const { shopId } = await seedShop(request, {
        programme: "sample",
        memberUserId: userId,
        member: { purchaseCount: 3, progressGold: 720 },
        visits: 3,
      });
      return { path: `/vault/${shopId}`, headers: { cookie } };
    },
  },
  {
    // The customer's own listings (three live), signed in.
    name: "market-mine",
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { userId, cookie } = await signIn(request, { role: "customer" });
      await seedListingsFor(request, userId, 3);
      return { path: "/market/mine", headers: { cookie } };
    },
  },
  {
    // The sell form for a customer who confirmed 18+ (the form, not the confirmation).
    name: "market-sell",
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { userId, cookie } = await signIn(request, { role: "customer" });
      const adult = await request.post("/api/test/market-adult", {
        data: { userId },
        headers: testApiHeaders(),
      });
      expect(adult.ok()).toBe(true);
      return { path: "/market/sell", headers: { cookie } };
    },
  },
  {
    // Editing one of the customer's own listings.
    name: "market-sell-edit",
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { userId, cookie } = await signIn(request, { role: "customer" });
      const adult = await request.post("/api/test/market-adult", {
        data: { userId },
        headers: testApiHeaders(),
      });
      expect(adult.ok()).toBe(true);
      const { ids } = await seedListingsFor(request, userId, 1);
      return { path: `/market/sell/${ids[0] ?? ""}`, headers: { cookie } };
    },
  },
  {
    // A seller's profile with their six live listings, seen by another signed-in customer.
    name: "market-seller",
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { sellerCode } = await seedListingsFor(request, undefined, 6);
      const { cookie } = await signIn(request, { role: "customer" });
      return { path: `/market/sellers/${sellerCode}`, headers: { cookie } };
    },
  },
  {
    // A removed listing's decision and appeal page, for its seller.
    name: "market-appeal",
    task: "P5-08",
    budget: CUSTOMER_BUDGET,
    setup: async (request) => {
      const { userId, cookie } = await signIn(request, { role: "customer" });
      const { ids } = await seedListingsFor(request, userId, 1);
      const res = await request.post("/api/test/moderation-decide", {
        data: {
          listingId: ids[0],
          action: "remove",
          reason: "Vapes and e-cigarettes can't be sold on the Marketplace.",
        },
        headers: testApiHeaders(),
      });
      expect(res.ok()).toBe(true);
      const { actionId } = (await res.json()) as { actionId: string };
      return { path: `/market/appeals/${actionId}`, headers: { cookie } };
    },
  },
  dashboardPage("dashboard-requests", "/dashboard/requests"),
  dashboardPage("dashboard-customers", "/dashboard/customers"),
  dashboardPage("dashboard-analytics", "/dashboard/analytics"),
  dashboardPage("dashboard-scan", "/dashboard/scan"),
  dashboardPage("dashboard-offers", "/dashboard/offers"),
];

for (const route of ROUTES) {
  const kb = P508_D_CEILINGS[route.name];
  if (kb !== undefined)
    route.accepted = { ...route.accepted, jsGzipBytes: { max: kb * 1024, by: P508_D } };
  const rebased = P508_R_CEILINGS[route.name];
  if (rebased !== undefined)
    route.accepted = { ...route.accepted, jsGzipBytes: { max: rebased * 1024, by: P508_R } };
  const countries = IC_CEILINGS[route.name];
  if (countries !== undefined)
    route.accepted = { ...route.accepted, jsGzipBytes: { max: countries * 1024, by: IC_ACCEPTED } };
  const lastRelease = P514_CEILINGS[route.name];
  if (lastRelease !== undefined)
    route.accepted = {
      ...route.accepted,
      jsGzipBytes: { max: lastRelease * 1024, by: P514_ACCEPTED },
    };
  if (P508_JUDGMENT.has(route.name))
    route.judgment = { ...route.judgment, jsGzipBytes: P508_JUDGMENT_BY };
}

/**
 * The on-demand scripts a route fetches after its HTML's own (a fresh, unthrottled page): those whose body contains
 * `marker`, with their gzip size. Waits up to 30 s for the marker (the game fetches its engine at idle).
 */
async function lazyChunkBytes(
  browser: Browser,
  url: string,
  headers: Record<string, string>,
  initial: readonly string[],
  marker: string,
): Promise<{ gzipBytes: number; chunks: { url: string; gzipBytes: number }[] }> {
  const context = await browser.newContext({
    extraHTTPHeaders: { ...clientHeaders(), ...headers },
  });
  try {
    const page = await context.newPage();
    const fetched: Promise<{ url: string; gzipBytes: number; hit: boolean } | null>[] = [];
    page.on("response", (res) => {
      if (res.request().resourceType() !== "script" || initial.includes(res.url())) return;
      fetched.push(
        res.body().then(
          (body) => ({
            url: res.url(),
            gzipBytes: gzipSync(body).length,
            hit: body.includes(marker),
          }),
          () => null,
        ),
      );
    });
    await page.goto(url);
    const hits = async () =>
      (await Promise.all(fetched)).filter((c): c is NonNullable<typeof c> => c?.hit === true);
    await expect.poll(async () => (await hits()).length, { timeout: 30_000 }).toBeGreaterThan(0);
    const chunks = (await hits()).map(({ url: u, gzipBytes }) => ({ url: u, gzipBytes }));
    return { gzipBytes: chunks.reduce((n, c) => n + c.gzipBytes, 0), chunks };
  } finally {
    await context.close();
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        if (addr && typeof addr === "object") resolve(addr.port);
        else reject(new Error("no port"));
      });
    });
  });
}

for (const route of ROUTES) {
  // Tags are literal for the title check: landing is P1-02, wallet-50 is P1-07, join is P2-08, offers is P3-05,
  // dashboard is P2-16, game is P4-06, market-home and listing-detail are P4-10, the rest P5-08 (`route.task`).
  test(`[P1-02][P1-07][P1-18][P2-08][P2-16][P3-05][P3-14][P4-06][P4-10][P5-08][DI-06] Lighthouse mobile: ${route.task} ${route.name} within DESIGN §12 budget`, async ({
    request,
    baseURL,
  }) => {
    test.setTimeout(420_000);
    const { path: routePath, headers = {} } = await route.setup(request);
    const url = new URL(routePath, baseURL).toString();
    const port = await freePort();
    const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
    try {
      // The host's speed before any throttling, in a page of its own (the E2E throttle's benchmark). A host slower
      // than the reference runs unthrottled (1×): it is then a slower device than the reference, so a pass there is
      // a pass with room to spare and a miss is re-checked on a faster laptop (said in the log line).
      const probe = await browser.newPage();
      const cpuScore = await hostCpuScore(probe);
      await probe.close();
      if (!canEmulate(4, cpuScore))
        console.warn(
          `[lighthouse] host CPU score ${cpuScore.toFixed(0)} is slower than the reference device at 4×: measured at 1×, stricter than the budget means`,
        );
      const cpuSlowdownMultiplier = throttleRate(4, cpuScore);
      const { default: lighthouse } = await import("lighthouse");
      const runs = [];
      for (let i = 0; i < LCP_RUNS; i++) {
        const result = await lighthouse(url, {
          port,
          logLevel: "error",
          output: "html",
          onlyCategories: ["performance"],
          throttlingMethod: "devtools",
          throttling: { ...SLOW_4G, cpuSlowdownMultiplier },
          // A fresh client IP, as every spec uses: the lookup limit is per IP (P1-02).
          extraHeaders: { ...clientHeaders(), ...headers },
        });
        if (!result) throw new Error("Lighthouse returned no result");
        const { lhr } = result;
        expect(lhr.runtimeError, lhr.runtimeError?.message).toBeUndefined();
        expect(lhr.configSettings.formFactor).toBe("mobile");
        expect(lhr.configSettings.throttlingMethod).toBe("devtools");
        expect(lhr.configSettings.throttling.cpuSlowdownMultiplier).toBe(cpuSlowdownMultiplier);
        runs.push({
          result,
          lcpMs: lhr.audits["largest-contentful-paint"]?.numericValue ?? Number.NaN,
          cls: lhr.audits["cumulative-layout-shift"]?.numericValue ?? Number.NaN,
        });
      }
      const lcpMs = median(runs.map((r) => r.lcpMs));
      // The report kept is the run whose LCP is the median (the one the verdict quotes).
      const kept = runs.reduce((a, b) =>
        Math.abs(b.lcpMs - lcpMs) < Math.abs(a.lcpMs - lcpMs) ? b : a,
      );
      const { lhr } = kept.result;

      // Initial JS: the scripts this route's HTML loads (lazy chunks such as Sentry-on-idle excluded).
      const html = await request.get(routePath, { headers: { ...clientHeaders(), ...headers } });
      expect(html.ok()).toBe(true);
      const scripts = htmlScriptUrls(await html.text(), url);
      expect(scripts.length).toBeGreaterThan(0);
      // Step D (P5-08 criterion 4): each initial chunk's gzip size, joined with `next analyze` by bundle-report.
      const chunks: { url: string; gzipBytes: number }[] = [];
      for (const src of scripts) {
        const body = await request.get(src);
        expect(body.ok(), src).toBe(true);
        chunks.push({ url: src, gzipBytes: gzipSync(await body.body()).length });
      }
      const jsGzipBytes = chunks.reduce((n, c) => n + c.gzipBytes, 0);
      const lazy = route.lazyChunk
        ? await lazyChunkBytes(browser, url, headers, scripts, route.lazyChunk.marker)
        : null;
      const metrics = {
        lcpMs,
        cls: Math.max(...runs.map((r) => r.cls)),
        jsGzipBytes,
      };
      const verdict = evaluateBudget(metrics, route.budget);
      const line = formatVerdict(route.name, verdict);
      const score = Math.round((lhr.categories.performance?.score ?? 0) * 100);

      mkdirSync(OUT, { recursive: true });
      writeFileSync(path.join(OUT, `${route.name}.html`), kept.result.report as string);
      writeFileSync(
        path.join(OUT, `${route.name}-chunks.json`),
        JSON.stringify({ route: route.name, url: routePath, jsGzipBytes, chunks }, null, 2),
      );
      const lcpRuns = runs.map((r) => Math.round(r.lcpMs));
      writeFileSync(
        path.join(OUT, `${route.name}.json`),
        JSON.stringify(
          {
            url: routePath,
            score,
            metrics,
            lcpRuns,
            cpuSlowdownMultiplier,
            verdict,
            scripts,
            ...(lazy && { lazyChunk: { ...route.lazyChunk, ...lazy } }),
          },
          null,
          2,
        ),
      );
      console.warn(
        `[lighthouse] ${line} · score ${score} · ${scripts.length} scripts · LCP runs ${lcpRuns.join("/")} ms · CPU ${cpuSlowdownMultiplier.toFixed(2)}× (host score ${cpuScore.toFixed(0)})`,
      );

      const unaccepted = verdict.metrics.filter((m) => {
        const ceiling = route.accepted?.[m.metric];
        if (ceiling && m.value <= ceiling.max) return false;
        return m.status === "fail" || (m.status === "judgment" && !route.judgment?.[m.metric]);
      });
      expect(
        unaccepted.map((m) => m.metric),
        line,
      ).toEqual([]);
      if (route.lazyChunk && lazy) {
        console.warn(
          `[lighthouse] ${route.name} ${route.lazyChunk.name}: ${(lazy.gzipBytes / 1024).toFixed(1)} KB gzip in ${String(lazy.chunks.length)} chunk(s) (budget ${String(route.lazyChunk.maxGzipBytes / 1024)} KB)`,
        );
        expect(lazy.chunks.length, `${route.lazyChunk.name} chunk fetched`).toBeGreaterThan(0);
        expect(lazy.gzipBytes, route.lazyChunk.name).toBeLessThanOrEqual(
          route.lazyChunk.maxGzipBytes,
        );
      }
    } finally {
      await browser.close();
    }
  });
}
