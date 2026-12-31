import { apply } from "./support/applications";
import { expect, test, testApiHeaders, uniqueEmail } from "./support/test";
import {
  ADMIN_ROUTES,
  CUSTOMER_ROUTES,
  type PortalRoute,
  SHOP_ROUTES,
} from "../../src/features/portal/routes";
import type { Page } from "@playwright/test";

/**
 * P0-12 step D (production build): a page for every route-table entry, the designed 403 / not-found /
 * error pages, and real status codes. Shells, role switcher, cache headers and the authz matrix: step E.
 */
const FORBIDDEN = "You don't have access to this page";
const NOT_FOUND = "We can't find that page";
/**
 * Linux WebKit can draw no frame for up to ~6 s after a load (KI-10): a heading shown on the first rendering
 * update waits that long, and a test that opens every route of a portal needs room for several such loads.
 */
const SETTLE = { timeout: 15_000 };

/** A dynamic route (`/shops/[id]`) opened through a real URL, with the heading that page shows. */
type Concrete = Record<string, { url: string; heading: string | RegExp }>;

async function expectPages(
  page: Page,
  routes: readonly PortalRoute[],
  concrete: Concrete = {},
): Promise<void> {
  for (const route of routes) {
    const real = concrete[route.path];
    // A new `[param]` route must be given a real URL here, never skipped silently.
    if (route.path.includes("[") && !real) throw new Error(`no concrete URL for ${route.path}`);
    const res = await page.goto(real?.url ?? route.path);
    expect(res?.status(), route.path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 }), route.path).toHaveText(
      real?.heading ?? (route.path === "/admin/system" ? "System" : route.label),
      SETTLE,
    );
    await expect(page.locator("main"), route.path).toHaveCount(1);
    await expect(page.locator(`[data-portal="${route.portal}"]`), route.path).toBeVisible();
  }
}

test.describe("[P0-12] portal pages", () => {
  // Each test opens many pages (KI-10 above; FOLLOWUPS, CI 45728932726).
  test.describe.configure({ timeout: 90_000 }); // 55-61 s on a busy laptop (gate of 23 Dec)

  test("a shop owner can open every shop route and sees its title", async ({
    page,
    signInAs,
    request,
  }) => {
    // P2-03: the customer profile needs a member of the owner's shop (a customer in its own cookie jar).
    const customer = await request.post("/api/test/session", {
      data: { role: "customer" },
      headers: testApiHeaders(),
    });
    expect(customer.status()).toBe(200);
    const { userId } = (await customer.json()) as { userId: string };
    const seeded = await request.post("/api/test/shop", {
      data: { status: "active", name: "Route Table Café", memberUserId: userId },
      headers: testApiHeaders(),
    });
    expect(seeded.ok()).toBe(true);
    const { shopId, membershipId } = (await seeded.json()) as {
      shopId: string;
      membershipId: string;
    };
    const owner = await signInAs("owner", { shopId });
    // P3-04: one offer of the shop (yesterday's Daily Drop, made by the owner; an ended offer is titled "Offer").
    const offer = await request.post("/api/test/offer-drop-yesterday", {
      data: { shopId, userId: owner.userId },
      headers: testApiHeaders(),
    });
    expect(offer.ok()).toBe(true);
    const { offerId } = (await offer.json()) as { offerId: string };
    // P3-03: one piece of feedback (the heading is its author's first name).
    const feedback = await request.post("/api/test/feedback", {
      data: { shopId, userId, stars: 4 },
      headers: testApiHeaders(),
    });
    expect(feedback.ok()).toBe(true);
    const { ids } = (await feedback.json()) as { ids: string[] };
    await expectPages(page, SHOP_ROUTES, {
      "/dashboard/feedback/[id]": {
        url: `/dashboard/feedback/${ids[0] ?? ""}`,
        heading: "Aisha",
      },
      // makeCustomerProfile's default name.
      "/dashboard/customers/[id]": {
        url: `/dashboard/customers/${membershipId}`,
        heading: "Aisha Khan",
      },
      "/dashboard/offers/[id]": { url: `/dashboard/offers/${offerId}`, heading: "Offer" },
    });
  });

  test("the admin owner can open every admin route and sees its title", async ({
    page,
    signInAs,
    request,
    createUser,
  }) => {
    // P2-09: the application page needs an application (the heading is its business name).
    const business = `Route Table Bakery ${String(Date.now())}`;
    await apply(page, business, uniqueEmail("portal-apply"));
    // P2-12: the shop page needs a shop (the heading is its name).
    const shopName = `Route Table Deli ${String(Date.now())}`;
    const seeded = await request.post("/api/test/shop", {
      data: { status: "active", name: shopName },
      headers: testApiHeaders(),
    });
    expect(seeded.ok()).toBe(true);
    const { shopId } = (await seeded.json()) as { shopId: string };
    // P2-13: the customer page needs an account (the heading is its name).
    const customer = await createUser("route-customer");
    // P4-08: a fraud flag's page needs a flag (the heading is its rule's label).
    // Its own account: the seed gives the customer a profile, which would rename the customer page above.
    const flagged = await createUser("route-fraud-customer");
    const fraud = await request.post("/api/test/fraud-flags", {
      data: { customerUserId: flagged.userId, shopName: `Route Fraud Café ${String(Date.now())}` },
      headers: testApiHeaders(),
    });
    expect(fraud.ok()).toBe(true);
    const { flags } = (await fraud.json()) as { flags: { receipt: string } };
    // P4-04 step F: a moderation item's page needs an item (the heading is the listing's title).
    const lampTitle = `Route moderated lamp ${String(Date.now())}`;
    const market = await request.post("/api/test/market-listings", {
      data: {
        sellerName: "Route Seller",
        listings: [{ title: lampTitle, pricePence: 1_000, category: "home" }],
      },
      headers: testApiHeaders(),
    });
    expect(market.ok()).toBe(true);
    const { ids: lampIds } = (await market.json()) as { ids: string[] };
    const decided = await request.post("/api/test/moderation-decide", {
      data: { listingId: lampIds[0], action: "remove", reason: "Route table check" },
      headers: testApiHeaders(),
    });
    expect(decided.ok()).toBe(true);
    const { itemId } = (await decided.json()) as { itemId: string };
    // P5-01 (C-314): a complaint's page needs a complaint (the heading is "Complaint", its reference and status).
    const complainant = await createUser("route-complaint-customer");
    const complaint = await request.post("/api/test/data-complaint", {
      data: { userId: complainant.userId },
      headers: testApiHeaders(),
    });
    expect(complaint.ok()).toBe(true);
    const { complaintId } = (await complaint.json()) as { complaintId: string };
    await signInAs("admin_owner");
    await page.goto("/admin/applications");
    const row = page.getByTestId("application-row").filter({ hasText: business });
    const applicationId = await row.getAttribute("data-application-id", SETTLE);
    await expectPages(page, ADMIN_ROUTES, {
      "/admin/applications/[id]": {
        url: `/admin/applications/${applicationId ?? ""}`,
        heading: business,
      },
      "/admin/shops/[id]": { url: `/admin/shops/${shopId}`, heading: shopName },
      "/admin/customers/[id]": {
        url: `/admin/customers/${customer.userId}`,
        heading: "Test Staff",
      },
      "/admin/fraud/[id]": {
        url: `/admin/fraud/${flags.receipt}`,
        heading: "Award far above the shop's average",
      },
      "/admin/moderation/[id]": { url: `/admin/moderation/${itemId}`, heading: lampTitle },
      "/admin/customers/complaints/[id]": {
        url: `/admin/customers/complaints/${complaintId}`,
        heading: /^Complaint\s+[0-9A-F]{8}\s*Received$/,
      },
    });
  });

  test("a customer can open every customer route; a visitor only the public ones", async ({
    page,
    signInAs,
    request,
  }) => {
    for (const route of CUSTOMER_ROUTES) {
      const res = await request.get(route.path, { maxRedirects: 0 });
      expect(res.status(), route.path).toBe(route.access === "public" ? 200 : 307);
    }
    const customer = await signInAs("customer");
    // P1-04: the shop page needs a shop the customer is a member of.
    const seeded = await page.request.post("/api/test/shop", {
      data: { status: "active", name: "Route Table Café", memberUserId: customer.userId },
      headers: testApiHeaders(),
    });
    expect(seeded.ok()).toBe(true);
    const { shopId } = (await seeded.json()) as { shopId: string };
    // P4-01: a live listing and its seller's profile (the Market is on in E2E).
    const market = await page.request.post("/api/test/market-listings", {
      data: {
        sellerName: "Route Seller",
        listings: [{ title: "Route table lamp", pricePence: 1_000, category: "home" }],
      },
      headers: testApiHeaders(),
    });
    expect(market.ok()).toBe(true);
    const listing = (await market.json()) as { sellerCode: string; ids: string[] };
    // P4-01 step G2: one of the customer's own listings, for its edit page.
    const own = await page.request.post("/api/test/market-listings", {
      data: {
        sellerName: "Test customer",
        sellerUserId: customer.userId,
        listings: [{ title: "Route own lamp", pricePence: 500, category: "home" }],
      },
      headers: testApiHeaders(),
    });
    expect(own.ok()).toBe(true);
    const ownListing = (await own.json()) as { ids: string[] };
    await expectPages(page, CUSTOMER_ROUTES, {
      "/market/[id]": { url: `/market/${listing.ids[0] ?? ""}`, heading: "Route table lamp" },
      "/market/sellers/[code]": {
        url: `/market/sellers/${listing.sellerCode}`,
        heading: "Route S.",
      },
      "/market/sell/[id]": {
        url: `/market/sell/${ownListing.ids[0] ?? ""}`,
        heading: "Edit listing",
      },
      // P4-04: a decision that isn't the caller's (or doesn't exist) is the not-found page.
      "/market/appeals/[id]": {
        url: "/market/appeals/0199d3e0-0000-7000-8000-00000000dead",
        heading: "We can't find that page",
      },
      // P3-05: an unknown offer is a page, not an error.
      "/offers/[id]": {
        url: "/offers/0199d3e0-0000-7000-8000-00000000dead",
        heading: "This offer is no longer available",
      },
      "/shops/[id]": { url: `/shops/${shopId}`, heading: "Route Table Café" },
      "/vault/[id]": { url: `/vault/${shopId}`, heading: "Your Gold Vault" },
    });
  });

  test("COMPLIANCE §1: Feedback has no way to an offer or a reward; Offers never mention reviews", async ({
    page,
    signInAs,
  }) => {
    await signInAs("owner");
    await page.goto("/dashboard/feedback");
    await expect(page.getByText("No ratings yet")).toBeVisible();
    // One link only, for a shop that isn't on Google yet: to its own settings.
    await expect(page.locator("main a, main button")).toHaveCount(1);
    await expect(page.locator("main").getByRole("link", { name: "Open Settings" })).toHaveAttribute(
      "href",
      "/dashboard/settings",
    );
    await expect(page.locator("main")).not.toContainText(/offer|reward|gold/i);
    // P3-04 made Offers a real page (its actions are offers.spec's); no offer is tied to a review or a rating.
    // Word-bounded, as the page says "start".
    await page.goto("/dashboard/offers");
    await expect(page.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/review|google|\bstars?\b|\brating/i);
  });

  test("shop staff opening an owner-only page get a real 403 with no shell", async ({
    page,
    signInAs,
  }) => {
    await signInAs("staff");
    for (const path of ["/dashboard/settings", "/dashboard/staff", "/dashboard/loyalty"]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(403);
      await expect(page.getByRole("heading", { level: 1, name: FORBIDDEN })).toBeVisible();
      await expect(page.locator("[data-portal]")).toHaveCount(0);
    }
  });

  test("the 403 page names no role and links to the user's own portal", async ({
    page,
    signInAs,
    shoot,
  }) => {
    await signInAs("customer");
    const res = await page.goto("/admin/team");
    expect(res?.status()).toBe(403);
    const main = page.locator('main[data-page="forbidden"]');
    await expect(main).toBeVisible();
    await expect(main).not.toContainText(/owner|staff|admin|support|moderator|finance/i);
    await expect(main.getByRole("link", { name: "Go to my home page" })).toHaveAttribute(
      "href",
      "/wallet",
    );
    const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await shoot(`forbidden-${width}`);
    }
    if (home) await page.setViewportSize(home);
    await main.getByRole("link", { name: "Go to my home page" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Wallet" })).toBeVisible();
  });

  test("an unknown path inside a portal is a real 404 inside that portal's shell", async ({
    page,
    signInAs,
    shoot,
  }) => {
    for (const [role, path, portal, back] of [
      ["staff", "/dashboard/nope", "shop", "/dashboard"],
      ["staff", "/dashboard/requests/nope/deeper", "shop", "/dashboard"],
      ["admin_support", "/admin/nope", "admin", "/admin"],
      ["customer", "/wallet/nope", "customer", "/wallet"],
    ] as const) {
      await page.context().clearCookies();
      await signInAs(role);
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(page.locator(`[data-portal="${portal}"]`), path).toBeVisible();
      await expect(page.locator("main"), path).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND }), path).toBeVisible();
      await expect(page.locator('[data-page="not-found"] a'), path).toHaveAttribute("href", back);
    }
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await shoot(`not-found-in-shell-${width}`);
    }
  });

  test("[P5-14] a state page inside a shell is centred above the dock, and long text at 200% stays in reach", async ({
    page,
    signInAs,
  }) => {
    /** How far the message's middle is from the middle of the content area (the dock's clearance left out), in px. */
    const offCentre = (): Promise<number> =>
      page.locator('main [data-page="not-found"]').evaluate((state) => {
        const main = state.closest("main");
        const first = state.firstElementChild;
        const last = state.lastElementChild;
        if (!main || !first || !last) throw new Error("no state page");
        const area = main.getBoundingClientRect();
        const bottom = area.bottom - parseFloat(getComputedStyle(main).paddingBottom);
        const middle =
          (first.getBoundingClientRect().top + last.getBoundingClientRect().bottom) / 2;
        return Math.abs(middle - (area.top + bottom) / 2);
      });
    for (const [role, path] of [
      ["customer", "/wallet/nope"],
      ["admin_support", "/admin/nope"],
    ] as const) {
      await page.context().clearCookies();
      await signInAs(role);
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
      for (const width of [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        // The link's top margin is part of the group, so the drawn middle may sit a few pixels off.
        await expect.poll(offCentre, { message: `${path} at ${String(width)}` }).toBeLessThan(6);
      }
    }
    // 320 × 480 with every text size doubled: nothing is cut off at the top and the way on can be scrolled to.
    await page.setViewportSize({ width: 320, height: 480 });
    await page.locator('main [data-page="not-found"]').evaluate((state) => {
      const all = [...state.querySelectorAll<HTMLElement>("*")];
      const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
      all.forEach((el, i) => {
        el.style.fontSize = `${String((sizes[i] ?? 16) * 2)}px`;
        el.style.lineHeight = "1.3";
      });
    });
    const inside = await page.locator('main [data-page="not-found"]').evaluate((state) => {
      const top = state.closest("main")?.getBoundingClientRect().top ?? 0;
      return (state.firstElementChild?.getBoundingClientRect().top ?? -1) >= top;
    });
    expect(inside, "the icon is not pushed above the content area").toBe(true);
    const wayOn = page.locator('main [data-page="not-found"] a');
    await wayOn.scrollIntoViewIfNeeded();
    await expect(wayOn).toBeInViewport({ ratio: 1 });
  });

  test("an unknown path is gated before it is a 404", async ({ page, signInAs, request }) => {
    // Signed out: sign in first (the path is never echoed into returnTo).
    for (const [path, to] of [
      ["/dashboard/nope", "/staff/sign-in?returnTo=%2Fdashboard"],
      ["/admin/nope", "/staff/sign-in?returnTo=%2Fadmin"],
      ["/wallet/nope", "/sign-in?returnTo=%2Fwallet"],
    ] as const) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(307);
      expect(res.headers().location, path).toBe(to);
    }
    // The wrong role: 403, not 404.
    await signInAs("customer");
    for (const path of ["/dashboard/nope", "/admin/nope"]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(403);
    }
    // The test-only error path does not exist for someone the gate refuses.
    expect((await page.goto("/dashboard/test-error"))?.status()).toBe(403);
  });

  test("a URL that matches no route is a real 404 with the designed page", async ({
    page,
    shoot,
  }) => {
    const res = await page.goto("/no-such-page");
    expect(res?.status()).toBe(404);
    const main = page.locator('main[data-page="not-found"]');
    await expect(main.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
    await expect(main.getByRole("link", { name: "Go to the home page" })).toHaveAttribute(
      "href",
      "/",
    );
    await expect(page).toHaveTitle("Page not found · Moz Rewards");
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await shoot(`not-found-root-${width}`);
    }
  });
});

test.describe("[P0-12] portal error pages (C-04)", () => {
  // The forced error is a deliberate 500: the browser logs it and the response is a 5xx.
  test.use({ guardAllow: [/^(console|pageerror|http5xx): /] });

  test("a page error shows the designed error page in the shell, never the error's text", async ({
    page,
    signInAs,
    shoot,
  }) => {
    for (const [role, path, portal] of [
      ["staff", "/dashboard/test-error", "shop"],
      ["admin_owner", "/admin/test-error", "admin"],
      ["customer", "/wallet/test-error", "customer"],
    ] as const) {
      await page.context().clearCookies();
      await signInAs(role);
      const res = await page.goto(path);
      expect(await res?.text(), path).not.toContain("internal-detail-must-not-show");
      const error = page.locator('[data-page="error"]');
      await expect(error.getByRole("heading", { level: 1 }), path).toHaveText(
        "Something went wrong",
      );
      await expect(page.locator(`[data-portal="${portal}"]`), path).toBeVisible();
      await expect(page.locator("[data-portal-nav]").filter({ visible: true }), path).toHaveCount(
        1,
      );
      await expect(page.locator("body"), path).not.toContainText("internal-detail-must-not-show");
      await expect(page.locator("body"), path).not.toContainText("Forced portal error");
      await expect(error.locator("[data-error-digest]"), path).toHaveText(/^\w+$/);
      await expect(error.getByRole("button", { name: "Try again" }), path).toBeEnabled();
    }
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await shoot(`error-in-shell-${width}`);
    }
  });
});
