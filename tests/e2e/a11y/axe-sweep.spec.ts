import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { checkDialog, walk } from "./focus-checks";
import { markupProblems, smallTargets } from "./markup-checks";
import { LEGAL_PAGES } from "../../../src/content/legal";
import { SWEEP_AREAS, type SweepArea } from "../../support/a11y-routes";
import { apply } from "../support/applications";
import { AXE_TAGS, expect, test, testApiHeaders, uniqueEmail } from "../support/test";
import type { Page } from "@playwright/test";

/**
 * P5-09 axe sweep on the production build (plan docs/plans/p5-09.md): every page of the app's route tree
 * (`tests/support/a11y-routes.ts`), signed in with the right role, over seeded data and in its empty state where that
 * is a different screen, at 390 and 1440. No serious or critical violation. Each area writes every finding, the minor
 * ones and what axe could not decide included, to `.artifacts/a11y/<width>/<area>.json`.
 *
 * Each page is then tabbed round once (step B, `focus-checks.ts`): skip link first, every control reached, its focus
 * seen, no trap. The dialogs, sheets and menus a page can open (`OPENERS`) are opened by keyboard and scanned too.
 *
 * It runs on pixel7 (set to 390 wide) and desktop1440 only: axe reads the DOM and computed styles, which the engines
 * share, and the shared guard still scans the last page of every WebKit test.
 */
const SIZES: Readonly<Record<string, { width: number; height: number }>> = {
  pixel7: { width: 390, height: 844 },
  desktop1440: { width: 1440, height: 900 },
};
const SETTLE_MS = 15_000;
const NO_SUCH_ID = "0199d3e0-0000-7000-8000-00000000dead";
const SHOP = { status: "active", name: "Brew & Bloom Café", details: true, programme: "sample" };

/** One page in one state. `route` is its pattern in SWEEP_AREAS. */
type Visit = {
  route: string;
  url?: string;
  state?: string;
  status?: number;
  /** The path the page ends on, when it isn't `url`'s (the invite page drops its token). */
  lands?: string;
};
type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>;
type Finding = { id: string; impact: string; help: string; nodes: string[] };
type Scan = {
  route: string;
  state: string;
  url: string;
  findings: Finding[];
  undecided: Finding[];
  /** What went wrong for a keyboard user: the walk round the page, and the dialogs opened on it. */
  keyboard: string[];
  /** Controls too small for a finger, live regions inside one another, errors no field is linked to (step C). */
  markup: string[];
};

/**
 * What opens a dialog, sheet or menu: each is pressed once per area, on the first page that shows it. `width` limits
 * it to the size that has it. An opener its area no longer shows fails the sweep.
 */
const OPENERS: Readonly<
  Partial<Record<SweepArea, readonly (string | { css: string; width: number })[]>>
> = {
  "customer-home": ["shop-leave", "shop-receipt-open", "reward-redeem"],
  "customer-market": ["market-report", "market-block", "my-listing-delete"],
  "shop-daily": [
    { css: '[data-portal-nav="bottom"] button[aria-haspopup="dialog"]', width: 390 },
    { css: 'button[aria-label^="Approve "]', width: 0 },
    { css: 'button[aria-label^="Reject "]', width: 0 },
    "suggestion-edit",
    "customers-export",
    "private-offer-open",
  ],
  "shop-manage": [
    "offer-end-early",
    { css: '[data-testid="offer-preview-open"]', width: 390 },
    "staff-invite-open",
  ],
  "admin-accounts": [
    "reject-open",
    "shop-suspend",
    "shop-close",
    "plan-renew",
    "customer-block",
    "customer-export",
    "customer-deletion",
    "recovery-open",
    "complaint-acknowledge",
    "complaint-close",
  ],
  "admin-trust": ["fraud-dismiss", "fraud-confirm", "featured-book", "team-invite-open"],
  "public-site": [
    "landing-rate",
    // Signed in and not a member yet: anyone else's "Collect points" is a link to another page.
    { css: 'a[data-testid="landing-collect"][href^="/s/"]', width: 0 },
  ],
};
const openersOf = (area: SweepArea, width: number): { name: string; css: string }[] =>
  (OPENERS[area] ?? []).flatMap((o) => {
    if (typeof o === "string") return [{ name: o, css: `[data-testid="${o}"]` }];
    return o.width === 0 || o.width === width ? [{ name: o.css, css: o.css }] : [];
  });

const finding = (r: AxeResults["violations"][number]): Finding => ({
  id: r.id,
  impact: r.impact ?? "unknown",
  help: r.help,
  nodes: r.nodes.map((n) =>
    [
      n.target.join(" "),
      n.html.slice(0, 160),
      [...n.any, ...n.all, ...n.none]
        .map((c) => c.message)
        .join("; ")
        .slice(0, 240),
    ].join(" :: "),
  ),
});

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

/** Hydrated, scrolled through once (so content revealed on scroll is shown), and no finite animation running. */
async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.title !== "" &&
      document.documentElement.hasAttribute("data-hydrated") &&
      !document.querySelector("[data-hydrating]"),
    undefined,
    { timeout: SETTLE_MS },
  );
  await page.evaluate(async (cap) => {
    const frame = (): Promise<void> =>
      new Promise((r) => {
        requestAnimationFrame(() => {
          r();
        });
      });
    const root = document.documentElement;
    for (let y = 0; y < root.scrollHeight; y += innerHeight) {
      scrollTo({ top: y, behavior: "instant" });
      await frame();
      await frame();
    }
    scrollTo({ top: 0, behavior: "instant" });
    await frame();
    const until = performance.now() + cap;
    const busy = (): boolean =>
      document
        .getAnimations()
        .some(
          (a) =>
            a.effect?.getComputedTiming().iterations !== Infinity &&
            (a.playState === "running" || a.pending),
        );
    while (busy() && performance.now() < until) await frame();
  }, 8_000);
}

/** Touch targets at the sweep's phone width and at 320 (DESIGN §13). A desktop has a pointer. */
async function targets(page: Page): Promise<string[]> {
  const size = page.viewportSize();
  if (!size || size.width > 500) return [];
  const out: string[] = [];
  for (const width of [size.width, 320]) {
    await page.setViewportSize({ ...size, width });
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    out.push(...(await smallTargets(page)).map((t) => `target at ${String(width)}: ${t}`));
  }
  await page.setViewportSize(size);
  return out;
}

async function scan(
  page: Page,
  visit: Visit,
  openers: { name: string; css: string }[] = [],
): Promise<Scan> {
  const url = visit.url ?? visit.route;
  const name = `${visit.route}${visit.state ? ` (${visit.state})` : ""}`;
  // Only the fragment differs from the page before: without this, no load happens.
  if (url.includes("#")) await page.goto("about:blank");
  const res = await page.goto(url);
  expect(res?.status(), name).toBe(visit.status ?? 200);
  await expect(page.locator("main").first(), name).toBeVisible({ timeout: SETTLE_MS });
  await settle(page);
  // A redirect would sweep another page under this one's name.
  const landed = new URL(page.url()).pathname;
  expect(landed, name).toBe(visit.lands ?? url.replace(/[?#].*$/, ""));
  if (visit.status === undefined)
    await expect(page.locator('[data-page="error"], [data-page="not-found"]'), name).toHaveCount(0);
  // Toasts fade on their own timer and are checked in overlays.spec (see the shared guard).
  const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).exclude(".m-toast").analyze();
  const keyboard = await walk(page);
  for (const opener of [...openers]) {
    const button = page.locator(`${opener.css}:not(:disabled)`).filter({ visible: true });
    if ((await button.count()) === 0) continue;
    openers.splice(openers.indexOf(opener), 1);
    keyboard.push(...(await checkDialog(page, button.first(), opener.name)));
  }
  const markup = [...(await markupProblems(page)), ...(await targets(page))];
  return {
    route: visit.route,
    state: visit.state ?? "default",
    url: landed,
    findings: axe.violations.map(finding),
    undecided: axe.incomplete.map(finding),
    keyboard,
    markup,
  };
}

/** Opens every visit, writes the area's report, then fails on a serious or critical violation or a route missed. */
async function sweep(
  page: Page,
  area: SweepArea,
  groups: readonly (() => Promise<Visit[]>)[],
): Promise<void> {
  const scans: Scan[] = [];
  const width = page.viewportSize()?.width ?? 0;
  // The desktop rail opens under a resting pointer (KI-206).
  await page.mouse.move(width - 1, 1);
  const openers = openersOf(area, width);
  for (const group of groups)
    for (const visit of await group()) scans.push(await scan(page, visit, openers));

  const dir = path.join(".artifacts", "a11y", String(width));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${area}.json`), `${JSON.stringify(scans, null, 2)}\n`);

  const bad = scans.flatMap((s) =>
    s.findings
      .filter((f) => f.impact === "serious" || f.impact === "critical")
      .map((f) => `${s.route} (${s.state}) ${f.impact} ${f.id}\n    ${f.nodes.join("\n    ")}`),
  );
  expect.soft(bad, `axe at ${String(width)}`).toEqual([]);
  expect
    .soft(
      scans.flatMap((s) => s.keyboard.map((k) => `${s.route} (${s.state}) ${k}`)),
      `keyboard at ${String(width)}`,
    )
    .toEqual([]);
  expect
    .soft(
      scans.flatMap((s) => s.markup.map((m) => `${s.route} (${s.state}) ${m}`)),
      `targets, live regions and form errors at ${String(width)}`,
    )
    .toEqual([]);
  expect
    .soft(
      openers.map((o) => o.name),
      `${area}: openers no page showed`,
    )
    .toEqual([]);
  const missed = SWEEP_AREAS[area].filter((r) => !scans.some((s) => s.route === r));
  expect(missed, `${area}: routes never opened`).toEqual([]);
}

test.describe("[P5-09] axe sweep", () => {
  // Up to 22 pages behind one sign-in and seeding. axe itself takes ~3.5 s a page (10 s on the settings form): an
  // area ran 1 min on a warm laptop and 2.6 min on a cold one (16 Dec 2026), so 3 min left a slow runner no room.
  test.describe.configure({ timeout: 300_000 });

  test.beforeEach(async ({ page }, info) => {
    const size = SIZES[info.project.name];
    test.skip(!size, "the sweep's two sizes run on pixel7 (390) and desktop1440");
    if (size) await page.setViewportSize(size);
  });

  test("finds a violation: a button with no name (the sweep's own negative check)", async ({
    page,
  }) => {
    const { findings } = await scan(page, {
      route: "/dev/guard-check",
      url: "/dev/guard-check?mode=axe",
    });
    expect(findings.map((f) => `${f.impact} ${f.id}`)).toContain("critical button-name");
    await page.goto("/dev/guard-check"); // a clean page for the guard's closing scan
  });

  test("customer: wallet, shop, vault, scan, notifications, game", async ({ page, signInAs }) => {
    await sweep(page, "customer-home", [
      async () => {
        await signInAs("customer");
        return ["/wallet", "/notifications", "/game", "/game/leaderboard"].map((route) => ({
          route,
          state: "empty",
        }));
      },
      async () => {
        await page.context().clearCookies();
        const { userId } = await signInAs("customer");
        const { shopId } = await post<{ shopId: string }>(page, "shop", {
          ...SHOP,
          memberUserId: userId,
          member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2, streakWeeks: 3 },
          visits: 2,
        });
        await post(page, "inbox", {
          userId,
          shopId,
          items: ["request_approved", "reward_redeemed", "offer_new", "announcement"].map(
            (type, i) => ({ type, minutesAgo: 5 + i * 1_500, read: i > 1 }),
          ),
        });
        await post(page, "offers", { shopId, offers: [{ title: "Two for one lattes" }] });
        for (const [fullName, score] of [
          ["Amira Khan", 900],
          ["Ben Taylor", 700],
          ["Cara Jones", 500],
        ] as const)
          await post(page, "game-board-player", {
            shopId,
            fullName,
            adult: true,
            optIn: true,
            score,
          });
        return [
          { route: "/wallet" },
          { route: "/wallet/[...rest]", url: "/wallet/nope", status: 404 },
          { route: "/shops/[id]", url: `/shops/${shopId}` },
          { route: "/vault/[id]", url: `/vault/${shopId}` },
          { route: "/scan" },
          { route: "/notifications" },
          { route: "/notifications/settings" },
          { route: "/game" },
          { route: "/game/leaderboard" },
          { route: "/wallet", url: "/admin", state: "403 page", status: 403 },
        ];
      },
    ]);
  });

  test("customer: market and offers", async ({ page, signInAs }) => {
    await sweep(page, "customer-market", [
      async () => {
        await signInAs("customer");
        return ["/market/mine", "/offers/saved"].map((route) => ({ route, state: "empty" }));
      },
      async () => {
        await page.context().clearCookies();
        const { userId } = await signInAs("customer");
        await post(page, "market-adult", { userId });
        const { shopId } = await post<{ shopId: string }>(page, "shop", {
          ...SHOP,
          memberUserId: userId,
        });
        const { ids: offers } = await post<{ ids: string[] }>(page, "offers", {
          shopId,
          offers: [
            { title: "Two for one lattes", featured: true },
            { title: "Free cookie today", kind: "daily_drop" },
          ],
        });
        const others = await post<{ sellerCode: string; ids: string[] }>(page, "market-listings", {
          sellerName: "Sweep Seller",
          listings: [
            {
              title: "Oak desk lamp",
              description: "Works well, small mark on the base.",
              pricePence: 1_500,
              category: "home",
              district: "NW1",
              phone: "+447911123456",
            },
            {
              title: "Free plant pots",
              pricePence: 0,
              category: "home",
              district: "E14",
              photos: 3,
            },
          ],
        });
        const mine = await post<{ ids: string[] }>(page, "market-listings", {
          sellerName: "Test customer",
          sellerUserId: userId,
          listings: [
            { title: "My bookcase", status: "active" },
            { title: "My sold chair", status: "sold" },
            { title: "My ended rug", status: "ended" },
            { title: "My waiting clock", status: "pending_review" },
            { title: "My removed shelf", status: "active" },
          ].map((l) => ({ ...l, pricePence: 900, category: "home" })),
        });
        const { actionId } = await post<{ actionId: string }>(page, "moderation-decide", {
          listingId: mine.ids[4],
          action: "remove",
          reason: "Not allowed on the Market",
        });
        return [
          { route: "/market" },
          { route: "/market/[id]", url: `/market/${others.ids[0] ?? ""}` },
          { route: "/market/[id]", url: `/market/${others.ids[1] ?? ""}`, state: "photos" },
          { route: "/market/sellers/[code]", url: `/market/sellers/${others.sellerCode}` },
          { route: "/market/sell" },
          { route: "/market/sell/[id]", url: `/market/sell/${mine.ids[0] ?? ""}` },
          { route: "/market/mine" },
          { route: "/market/appeals/[id]", url: `/market/appeals/${actionId}` },
          { route: "/offers" },
          { route: "/offers/[id]", url: `/offers/${offers[0] ?? ""}` },
          { route: "/offers/[id]", url: `/offers/${NO_SUCH_ID}`, state: "gone" },
        ];
      },
      async () => {
        await page.goto("/offers");
        await page.getByTestId("offer-save").first().click();
        await expect(page.getByTestId("offer-save").first()).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        return [{ route: "/offers/saved" }];
      },
      async () => {
        await page.context().clearCookies();
        return ["/offers", "/market"].map((route) => ({ route, state: "visitor" }));
      },
    ]);
  });

  test("customer: Me, privacy and data", async ({ page, signInAs }) => {
    await sweep(page, "customer-me", [
      async () => {
        await signInAs("customer", { profile: false });
        return [{ route: "/me", state: "no profile yet" }];
      },
      async () => {
        await page.context().clearCookies();
        const { userId } = await signInAs("customer");
        await post(page, "shop", {
          ...SHOP,
          memberUserId: userId,
          member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2 },
          visits: 2,
        });
        await post(page, "monthly-recap", {
          userId,
          visits: 6,
          gold: 320,
          ingots: 1,
          favouriteShopName: SHOP.name,
        });
        return SWEEP_AREAS["customer-me"].map((route) => ({ route }));
      },
    ]);
  });

  test("shop: dashboard, requests, customers, suggestions, feedback", async ({
    page,
    signInAs,
  }) => {
    await sweep(page, "shop-daily", [
      async () => {
        await signInAs("owner");
        return [
          "/dashboard",
          "/dashboard/requests",
          "/dashboard/customers",
          "/dashboard/suggestions",
          "/dashboard/feedback",
        ].map((route) => ({ route, state: "empty" }));
      },
      async () => {
        await page.context().clearCookies();
        const { userId } = await signInAs("customer");
        const { shopId, membershipId } = await post<{ shopId: string; membershipId: string }>(
          page,
          "shop",
          {
            ...SHOP,
            memberUserId: userId,
            member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2, tier: "silver" },
            visits: 2,
            openRequests: 3,
          },
        );
        const { ids } = await post<{ ids: string[] }>(page, "feedback", {
          shopId,
          userId,
          stars: 2,
          note: "The queue was long today.",
        });
        await post(page, "suggestion-member", {
          shopId,
          name: "Amira Khan",
          birthdayInDays: 7,
          optIn: true,
          joinedDaysAgo: 200,
          lastVisitDaysAgo: 10,
        });
        await post(page, "suggestion-jobs", { shopId });
        await page.context().clearCookies();
        await signInAs("owner", { shopId });
        return [
          { route: "/dashboard" },
          { route: "/dashboard/[...rest]", url: "/dashboard/nope", status: 404 },
          { route: "/dashboard/requests" },
          { route: "/dashboard/scan" },
          { route: "/dashboard/customers" },
          { route: "/dashboard/customers/[id]", url: `/dashboard/customers/${membershipId}` },
          { route: "/dashboard/suggestions" },
          { route: "/dashboard/feedback" },
          { route: "/dashboard/feedback/[id]", url: `/dashboard/feedback/${ids[0] ?? ""}` },
        ];
      },
      async () => {
        await page.context().clearCookies();
        await signInAs("staff");
        return [{ route: "/dashboard", state: "staff" }];
      },
    ]);
  });

  test("shop: offers, loyalty, analytics, kit, staff, settings", async ({ page, signInAs }) => {
    await sweep(page, "shop-manage", [
      async () => {
        await signInAs("owner");
        return ["/dashboard/offers", "/dashboard/analytics", "/dashboard/loyalty"].map((route) => ({
          route,
          state: "empty",
        }));
      },
      async () => {
        await page.context().clearCookies();
        const { userId } = await signInAs("customer");
        const { shopId } = await post<{ shopId: string }>(page, "shop", {
          ...SHOP,
          memberUserId: userId,
          visits: 2,
          quickPicks: [{ label: "Latte", pricePence: 350 }],
        });
        await page.context().clearCookies();
        const owner = await signInAs("owner", { shopId });
        const { offerId } = await post<{ offerId: string }>(page, "offer-drop-yesterday", {
          shopId,
          userId: owner.userId,
        });
        const { ids } = await post<{ ids: string[] }>(page, "offers", {
          shopId,
          offers: [{ title: "Two for one lattes" }],
        });
        await post(page, "kit-pdfs", { shopId });
        const offer = (id: string, state: string): Visit => ({
          route: "/dashboard/offers/[id]",
          url: `/dashboard/offers/${id}`,
          state,
        });
        return [
          { route: "/dashboard/offers" },
          { route: "/dashboard/offers/new" },
          offer(ids[0] ?? "", "live"),
          offer(offerId, "ended"),
          { route: "/dashboard/announcements" },
          { route: "/dashboard/loyalty" },
          { route: "/dashboard/analytics" },
          { route: "/dashboard/kit" },
          { route: "/dashboard/staff" },
          { route: "/dashboard/settings" },
        ];
      },
    ]);
  });

  test("admin: overview, applications, shops, plans, tags, customers", async ({
    page,
    signInAs,
    createUser,
  }) => {
    await sweep(page, "admin-accounts", [
      async () => {
        const business = `Sweep Bakery ${String(Date.now())}`;
        await apply(page, business, uniqueEmail("sweep-apply"));
        const customer = await createUser("sweep-customer");
        const { shopId } = await post<{ shopId: string }>(page, "shop", {
          ...SHOP,
          name: `Sweep Deli ${String(Date.now())}`,
          memberUserId: customer.userId,
        });
        await post(page, "shop-plan", { shopId, expiresInDays: 5 });
        const { complaintId } = await post<{ complaintId: string }>(page, "data-complaint", {
          userId: customer.userId,
        });
        await signInAs("admin_owner");
        await page.goto("/admin/applications");
        const applicationId = await page
          .getByTestId("application-row")
          .filter({ hasText: business })
          .getAttribute("data-application-id", { timeout: SETTLE_MS });
        return [
          { route: "/admin" },
          { route: "/admin/[...rest]", url: "/admin/nope", status: 404 },
          { route: "/admin/applications" },
          { route: "/admin/applications/[id]", url: `/admin/applications/${applicationId ?? ""}` },
          { route: "/admin/shops" },
          { route: "/admin/shops/[id]", url: `/admin/shops/${shopId}` },
          { route: "/admin/plans" },
          { route: "/admin/qr-nfc" },
          { route: "/admin/customers" },
          { route: "/admin/customers/[id]", url: `/admin/customers/${customer.userId}` },
          { route: "/admin/customers/requests" },
          {
            route: "/admin/customers/complaints/[id]",
            url: `/admin/customers/complaints/${complaintId}`,
          },
        ];
      },
    ]);
  });

  test("admin: moderation, fraud, content, broadcasts, audit, team, system", async ({
    page,
    signInAs,
    createUser,
  }) => {
    await sweep(page, "admin-trust", [
      async () => {
        const flagged = await createUser("sweep-fraud");
        const { flags } = await post<{ flags: { receipt: string; failed: string } }>(
          page,
          "fraud-flags",
          { customerUserId: flagged.userId, shopName: `Sweep Fraud Café ${String(Date.now())}` },
        );
        const market = await post<{ ids: string[] }>(page, "market-listings", {
          sellerName: "Sweep Moderated",
          listings: [{ title: "Sweep removed lamp", pricePence: 1_000, category: "home" }],
        });
        const { itemId } = await post<{ itemId: string }>(page, "moderation-decide", {
          listingId: market.ids[0],
          action: "remove",
          reason: "Accessibility sweep",
        });
        await post(page, "failed-jobs", {
          jobs: [{ jobName: "email-sweep", error: "Mailbox unavailable" }],
        });
        await signInAs("admin_owner");
        const flag = (id: string, state: string): Visit => ({
          route: "/admin/fraud/[id]",
          url: `/admin/fraud/${id}`,
          state,
        });
        return [
          { route: "/admin/moderation" },
          { route: "/admin/moderation/[id]", url: `/admin/moderation/${itemId}` },
          { route: "/admin/fraud" },
          flag(flags.receipt, "open"),
          flag(flags.failed, "action failed"),
          { route: "/admin/featured" },
          { route: "/admin/content" },
          { route: "/admin/broadcasts" },
          { route: "/admin/audit" },
          { route: "/admin/team" },
          { route: "/admin/system" },
        ];
      },
    ]);
  });

  test("public: sign-in, emailed links, team invite, account deletion", async ({
    page,
    signInAs,
    mail,
  }) => {
    await sweep(page, "public-account", [
      async () => {
        const { email, shopId } = await signInAs("owner");
        await post(page, "weekly-owner-email", { shopId });
        const weekly = await mail.latestTo(email, { subject: "your week on Moz Rewards" });
        const footer = /href="([^"]*\/email\/weekly-unsubscribe\?token=[^"]+)"/.exec(
          weekly.html,
        )?.[1];
        const unsubscribe = new URL((footer ?? "").replaceAll("&amp;", "&"));
        const invitee = uniqueEmail("sweep-invitee");
        await page.goto("/dashboard/staff");
        await page.getByTestId("staff-invite-open").click();
        await page
          .getByTestId("staff-invite-dialog")
          .getByTestId("staff-invite-email")
          .fill(invitee);
        await page.getByTestId("staff-invite-send").click();
        await expect(page.getByTestId("staff-invite-row")).toContainText(invitee, {
          timeout: SETTLE_MS,
        });
        const invite = new URL(mail.firstLink((await mail.latestTo(invitee)).text) ?? "");
        await page.context().clearCookies();
        // An emailed link's shape (id.token): the page shows its button and calls nothing until it is pressed.
        const held = `${NO_SUCH_ID}.${"a".repeat(43)}`;
        const token = "a".repeat(32);
        return [
          { route: "/sign-in" },
          { route: "/sign-in/confirm", url: `/sign-in/confirm?token=${token}` },
          {
            route: "/sign-in/confirm",
            url: `/sign-in/confirm?token=${token}&retry=busy`,
            state: "busy",
          },
          { route: "/sign-in/link-expired" },
          { route: "/staff/sign-in" },
          {
            route: "/staff/invite",
            url: `${invite.pathname}${invite.search}`,
            lands: "/staff/invite",
          },
          { route: "/staff/forgot-password" },
          { route: "/staff/reset-password", state: "link missing" },
          { route: "/staff/reset-password", url: `/staff/reset-password#${"a".repeat(43)}` },
          { route: "/account/recovery/confirm", state: "link missing" },
          {
            route: "/account/recovery/confirm",
            url: "/account/recovery/confirm?result=confirmed",
            state: "done",
          },
          { route: "/account/recovery/confirm", url: `/account/recovery/confirm#${held}` },
          { route: "/account/recovery/cancel", url: `/account/recovery/cancel#${held}` },
          { route: "/my-data/download", url: `/my-data/download#${held}` },
          { route: "/email/weekly-unsubscribe", state: "link expired" },
          {
            route: "/email/weekly-unsubscribe",
            url: `${unsubscribe.pathname}${unsubscribe.search}`,
          },
          { route: "/delete-account" },
          { route: "/delete-account/done" },
        ];
      },
      async () => {
        await page.context().clearCookies();
        await signInAs("owner", { totp: true });
        return [{ route: "/staff/security" }];
      },
    ]);
  });

  test("public: landing, shop pages, help, offline, legal pages", async ({ page, signInAs }) => {
    await sweep(page, "public-site", [
      async () => {
        const open = await post<{ shopCode: string }>(page, "shop", SHOP);
        const closed = await post<{ shopCode: string }>(page, "shop", {
          ...SHOP,
          status: "closed",
        });
        return [
          { route: "/" },
          { route: "/join" },
          { route: "/s/[code]", url: `/s/${open.shopCode}` },
          { route: "/s/[code]", url: `/s/${closed.shopCode}`, state: "closed shop" },
          { route: "/t/[id]", url: "/t/nope", state: "unknown tag", status: 404 },
          { route: "/help" },
          { route: "/install" },
          { route: "/install/shops" },
          { route: "/offline" },
          { route: "/terms" },
          { route: "/terms/shop" },
          { route: "/privacy" },
          { route: "/vulnerability-disclosure" },
          ...Object.keys(LEGAL_PAGES).map((slug) => ({
            route: "/legal/[slug]",
            url: `/legal/${slug}`,
            state: slug,
          })),
        ];
      },
      async () => {
        const { shopCode } = await post<{ shopCode: string }>(page, "shop", SHOP);
        await signInAs("customer", { profile: false });
        return [{ route: "/s/[code]", url: `/s/${shopCode}`, state: "signed in, joining" }];
      },
    ]);
  });
});
