import { createECDH, randomBytes } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { devices } from "@playwright/test";
import { trackRsc } from "./support/rsc";
import { AXE_TAGS, expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Page } from "@playwright/test";

/**
 * P3-07 on the production build: the notification inbox (filters, unread dots, Mark all read, the desktop detail
 * panel, 404 for another user's id), the Wallet bell's count (C-87), a shop's reply opening in view (C-206), and the
 * push flow: no permission prompt on load, the explainer only after points, "Not now" remembered, turning push on from
 * a press, and the subscribe server action refusing a cross-origin POST (security design MUST 8). P5-14: push follows the
 * session on admin, view-as and public pages too, and what still shows on the phone closes at sign-out.
 */
const SERVER_MS = 15_000;

async function seed<T>(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`/api/test/${path}`, { data, headers: testApiHeaders() });
  expect(res.status(), path).toBe(200);
  return (await res.json()) as T;
}

type Item = { type: string; minutesAgo: number; read?: boolean; shopless?: boolean };
const inbox = (request: APIRequestContext, userId: string, shopId: string, items: Item[]) =>
  seed<{ ids: string[] }>(request, "inbox", { userId, shopId, items });

/** A shop the customer belongs to; `visits` approved visits give them points (and one "Points added" notice each). */
async function memberShop(page: Page, userId: string, visits = 0): Promise<string> {
  const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
    status: "active",
    name: "Brew & Bloom Café",
    programme: true,
    memberUserId: userId,
    visits,
  });
  return shopId;
}

const rows = (page: Page) => page.getByTestId("inbox-list").getByTestId("inbox-row");
const dots = (page: Page) => page.getByTestId("inbox-list").getByTestId("inbox-unread-dot");
/** The gold dots a person sees: a read row's slot is there but invisible. */
const goldOnScreen = (page: Page) =>
  page.getByTestId("inbox-list").locator(".bg-gold").filter({ visible: true });

test("[P3-07] the inbox filters, shows unread dots, opens a row in the desktop panel and marks all read", async ({
  page,
  signInAs,
  createUser,
  shoot,
}) => {
  test.setTimeout(120_000);
  const rsc = trackRsc(page);
  const me = await signInAs("customer", { profile: true });
  const shopId = await memberShop(page, me.userId);
  await inbox(page.request, me.userId, shopId, [
    { type: "private_offer", minutesAgo: 5 },
    { type: "request_approved", minutesAgo: 40 },
    { type: "points_expiry_warning", minutesAgo: 120, read: true },
    { type: "shop_closing", minutesAgo: 60 * 26 },
    { type: "loyalty_change_notice", minutesAgo: 60 * 24 * 3 },
    // Written without a shop in the app (dsar-export-job), so seeded without one (P3-14 design L4).
    { type: "data_export_ready", minutesAgo: 60 * 24 * 10, shopless: true },
  ]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/notifications");
  await expect(page.getByRole("heading", { level: 1, name: "Notifications" })).toBeVisible();
  await expect(rows(page)).toHaveCount(6);
  await expect(dots(page)).toHaveCount(5);
  await expect(page.getByTestId("inbox-filter-all")).toHaveText("All(5 unread)");
  await expect(page.getByTestId("inbox-filter-all")).toHaveAttribute("aria-current", "page");
  // P3-C close D11: every chip carries its group's icon (hidden from assistive tech; the names above stay plain).
  for (const key of ["all", "offers", "rewards", "shops"])
    await expect(
      page.getByTestId(`inbox-filter-${key}`).locator('svg[aria-hidden="true"]'),
    ).toHaveCount(1);
  await expect(rows(page).first()).toContainText("An offer for you");
  await expect(rows(page).first()).toContainText("Brew & Bloom Café sent you a private offer.");
  // An account notice has no shop line (P3-14 design L4).
  await expect(rows(page).filter({ hasText: "Your data is ready" })).not.toContainText(
    "Brew & Bloom Café",
  );
  // The mobile header's bell is the current item here (FOLLOWUPS, P1-B close QA L3).
  await expect(
    page.getByRole("banner").getByRole("link", { name: "Notifications" }),
  ).toHaveAttribute("aria-current", "page");
  await shoot("inbox-390");
  await page.setViewportSize({ width: 320, height: 700 });
  await shoot("inbox-320");

  await page.getByTestId("inbox-filter-offers").click();
  await expect(page).toHaveURL(/\/notifications\?filter=offers$/);
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId("inbox-filter-rewards").click();
  await expect(page).toHaveURL(/filter=rewards$/);
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId("inbox-filter-shops").click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId("inbox-filter-all").click();
  await expect(rows(page)).toHaveCount(6);

  // Desktop: the list in the middle, the opened row on the right; opening it reads it.
  await page.setViewportSize({ width: 1440, height: 900 });
  const detail = page.getByTestId("inbox-detail");
  await expect(detail).toContainText("Choose a notification");
  await rows(page).nth(1).click();
  await expect(page).toHaveURL(/\/notifications\?id=[0-9a-f-]{36}$/);
  await expect(detail.getByTestId("inbox-detail-title")).toHaveText("Points added");
  await expect(detail).toContainText("Brew & Bloom Café added 120 gold.");
  await expect(detail.getByTestId("inbox-detail-open")).toHaveAttribute("href", `/shops/${shopId}`);
  await expect(rows(page).nth(1)).toHaveAttribute("aria-current", "true");
  await expect(dots(page)).toHaveCount(4, { timeout: SERVER_MS });
  await expect(page.getByTestId("inbox-filter-all")).toHaveText("All(4 unread)", {
    timeout: SERVER_MS,
  });
  // A read row keeps the dot's slot but never shows the dot (P3 close review HIGH): four gold dots on screen, not five.
  await expect(rows(page).nth(1).locator(".bg-gold")).toBeHidden();
  await expect(goldOnScreen(page)).toHaveCount(4);
  // A read row keeps the dot's slot, so its time ends where an unread row's does (P3-14 design L3).
  const timeRight = async (n: number): Promise<number> => {
    const box = await rows(page).nth(n).getByTestId("inbox-row-time").boundingBox();
    if (!box) throw new Error(`row ${n} has no time box`);
    return box.x + box.width;
  };
  expect(Math.abs((await timeRight(1)) - (await timeRight(0)))).toBeLessThanOrEqual(1);
  await shoot("inbox-1440", { fullPage: false });

  const refreshes = rsc.mark();
  await page.getByTestId("inbox-mark-all").click();
  await expect(dots(page)).toHaveCount(0);
  await expect(page.getByTestId("inbox-mark-all")).toHaveCount(0, { timeout: SERVER_MS });
  await expect(goldOnScreen(page)).toHaveCount(0);
  await rsc.refreshed(refreshes);
  await page.reload();
  await expect(rows(page)).toHaveCount(6);
  await expect(dots(page)).toHaveCount(0);
  await expect(page.getByTestId("inbox-filter-all")).toHaveText("All");

  // Another user's notification and an unknown id get the same 404 (MUST 14).
  const other = await createUser("inbox-other");
  const [theirs] = (
    await inbox(page.request, other.userId, shopId, [{ type: "request_approved", minutesAgo: 1 }])
  ).ids;
  // The page streams (the portal's loading boundary), so the not-found page arrives inside a 200 like every portal page.
  for (const id of [theirs ?? "", "0193d1c4-0000-7000-8000-000000000000"]) {
    await page.goto(`/notifications?id=${id}`);
    await expect(page.getByRole("heading", { name: "We can't find that page" })).toBeVisible();
    await expect(page.getByTestId("inbox-detail")).toHaveCount(0);
    expect(await page.content()).not.toContain("Points added");
  }
});

test("[P3-07] C-87: the Wallet bell at 390 counts unread notifications, says 99+ above 99 and nothing at 0", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer", { profile: true });
  const shopId = await memberShop(page, me.userId);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wallet");
  const bell = page.getByTestId("wallet-bell");
  await expect(bell).toHaveAttribute("aria-label", "Notifications");
  await expect(page.getByTestId("wallet-bell-badge")).toHaveCount(0);

  await inbox(page.request, me.userId, shopId, [
    { type: "request_approved", minutesAgo: 1 },
    { type: "private_offer", minutesAgo: 2 },
    { type: "shop_closing", minutesAgo: 3, read: true },
    { type: "reward_redeemed", minutesAgo: 4 },
  ]);
  await page.reload();
  await expect(bell).toHaveAttribute("aria-label", "Notifications, 3 new");
  await expect(page.getByTestId("wallet-bell-badge")).toHaveText("3");
  await shoot("wallet-bell-390", { fullPage: false });

  await inbox(
    page.request,
    me.userId,
    shopId,
    Array.from({ length: 100 }, (_, i) => ({ type: "reward_redeemed", minutesAgo: 10 + i })),
  );
  await page.reload();
  await expect(bell).toHaveAttribute("aria-label", "Notifications, 103 new");
  await expect(page.getByTestId("wallet-bell-badge")).toHaveText("99+");

  const rsc = trackRsc(page);
  await bell.click();
  await expect(page).toHaveURL(/\/notifications$/);
  const refreshes = rsc.mark();
  await page.getByTestId("inbox-mark-all").click();
  await expect(page.getByTestId("inbox-mark-all")).toHaveCount(0, { timeout: SERVER_MS });
  await rsc.refreshed(refreshes);
  await page.goto("/wallet");
  await expect(bell).toHaveAttribute("aria-label", "Notifications");
  await expect(page.getByTestId("wallet-bell-badge")).toHaveCount(0);
});

test("[P3-07] P3-C close Q1/Q2: the desktop rail shows the unread count, and both counts pass axe", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer", { profile: true });
  const shopId = await memberShop(page, me.userId);
  await inbox(page.request, me.userId, shopId, [
    { type: "request_approved", minutesAgo: 1 },
    { type: "private_offer", minutesAgo: 2 },
    { type: "reward_redeemed", minutesAgo: 3 },
  ]);
  const scan = async (selector: string): Promise<void> => {
    const axe = await new AxeBuilder({ page }).include(selector).withTags(AXE_TAGS).analyze();
    expect(
      axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    ).toEqual([]);
  };

  // Desktop (Q1): the Wallet bell is phone-only, so the rail's Notifications item carries the count.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/wallet");
  const rail = page.locator('[data-portal-nav="side"]');
  const item = rail.getByRole("link", { name: /^Notifications/ });
  await expect(item).toHaveAccessibleName("Notifications (3 new)");
  await expect(item.getByTestId("nav-count")).toHaveText("3");
  await expect(item.getByTestId("nav-count")).toBeVisible();
  await expect(rail.getByTestId("nav-count")).toHaveCount(1);
  await scan('[data-portal-nav="side"]');
  await shoot("rail-count-1440", { fullPage: false });

  // Phone (Q2): the bell's pill has obsidian figures on ember (white was ~2.6:1).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wallet");
  await expect(page.getByTestId("wallet-bell-badge")).toHaveText("3");
  await scan('[data-testid="wallet-bell"]');
});

test.describe("[P3-07] P3-C close: the inbox on phones and keyboards", () => {
  // Q4 below makes the mark-read action fail on purpose: the failed POST and the browser's echo of it.
  // (One pattern: a second array item would be read as fixture options.)
  test.use({
    guardAllow: [
      /^(?:requestfailed: POST \S+\/notifications\?id=\S+ |console: Failed to load resource: (?:net::ERR_FAILED|.*notifications\?id=))/,
    ],
  });

  test("[P3-07] P3-C close D1/D4/Q3/Q4: an announcement opens in the inbox on a phone, focus moves to it, long names wrap, an offline open keeps its dot", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const me = await signInAs("customer", { profile: true });
    const shopId = await memberShop(page, me.userId);
    const longName = `The Old Bakehouse & Garden Kitchen of St Mary's Lane, Little Chalfont ${Date.now() % 1e6}`;
    const { shopId: longShop } = await seed<{ shopId: string }>(page.request, "shop", {
      status: "active",
      name: longName.padEnd(80, "x"),
      programme: true,
      memberUserId: me.userId,
    });
    await inbox(page.request, me.userId, longShop, [{ type: "shop_closing", minutesAgo: 30 }]);
    await inbox(page.request, me.userId, shopId, [
      { type: "announcement", minutesAgo: 1 },
      { type: "request_approved", minutesAgo: 2 },
    ]);

    // Q3 at 320: the time goes under the title, so an 80-character shop name keeps the row's width.
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/notifications");
    await expect(rows(page)).toHaveCount(3);
    const closing = rows(page).filter({ hasText: "has closed" });
    // Rows rise in on load (a transform), so read the boxes until they settle.
    const layout = async (): Promise<{ below: boolean; width: number }> => {
      const title = await closing.getByTestId("inbox-row-title").boundingBox();
      const time = await closing.getByTestId("inbox-row-time").boundingBox();
      if (!title || !time) return { below: false, width: 0 };
      return { below: time.y >= title.y + title.height - 1, width: Math.round(title.width) };
    };
    // The row's whole text column (~176px at 320), was ~100 beside the time.
    await expect.poll(layout).toMatchObject({ below: true });
    expect((await layout()).width).toBeGreaterThan(150);
    await shoot("inbox-long-name-320");

    // D1 on a phone: a shop's announcement opens here, whole, with its Open button; other rows still go to their page.
    await page.setViewportSize({ width: 390, height: 844 });
    const announcement = rows(page).filter({ hasText: "Live music on Friday" });
    await expect(rows(page).filter({ hasText: "Points added" })).toHaveAttribute(
      "href",
      `/shops/${shopId}`,
    );
    await expect(dots(page)).toHaveCount(3);
    await announcement.click();
    await expect(page).toHaveURL(/\/notifications\?id=[0-9a-f-]{36}$/);
    const detail = page.getByTestId("inbox-detail");
    await expect(detail.getByTestId("inbox-detail-title")).toHaveText("Live music on Friday");
    await expect(detail).toContainText("Join us from 7pm for live jazz and half-price cakes.");
    await expect(detail.getByTestId("inbox-detail-open")).toBeVisible();
    // D4: focus is on the opened notification's title.
    await expect(detail.getByTestId("inbox-detail-title")).toBeFocused();
    await expect(dots(page)).toHaveCount(2, { timeout: SERVER_MS });
    await shoot("inbox-announcement-390");

    // D4 on desktop: opening a row from the list moves focus to the panel's title.
    await page.setViewportSize({ width: 1440, height: 900 });
    await rows(page).filter({ hasText: "has closed" }).click();
    await expect(detail.getByTestId("inbox-detail-title")).toHaveText(/has closed$/);
    await expect(detail.getByTestId("inbox-detail-title")).toBeFocused();
    await expect(dots(page)).toHaveCount(1, { timeout: SERVER_MS });

    // Q4: a read that isn't saved (the connection drops as the row opens) gives the dot back, as a reload would show.
    // Only the mark-read action fails: going offline outright makes Next fall back to a full page load.
    await page.route("**/notifications?*", (route) =>
      route.request().method() === "POST" ? route.abort("failed") : route.continue(),
    );
    const points = rows(page).filter({ hasText: "Points added" });
    await points.click();
    await expect(detail.getByTestId("inbox-detail-title")).toHaveText("Points added");
    await expect(points.getByTestId("inbox-unread-dot")).toHaveCount(1);
    await expect(dots(page)).toHaveCount(1);
    await page.unroute("**/notifications?*");
  });
});

test("[P3-07] P3-C close D3: notification settings stack on a phone and sit in two columns from 1024px, in one order", async ({
  page,
  signInAs,
  shoot,
}) => {
  const me = await signInAs("customer", { profile: true });
  await memberShop(page, me.userId);
  const ids = [
    "push-device",
    "notification-in-app",
    "notification-categories",
    "notification-shops",
  ];
  const boxes = async () => {
    const out = [];
    for (const id of ids) {
      const box = await page.getByTestId(id).boundingBox();
      out.push(box ?? { x: -1, y: -1, width: 0, height: 0 });
    }
    return out;
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/notifications/settings");
  await expect(page.getByTestId("notification-shops")).toContainText("Brew & Bloom Café");
  // Phone: one column, device settings first (the same order a keyboard and a screen reader take).
  await expect
    .poll(async () => {
      const [push, inApp, kinds, shops] = await boxes();
      return Boolean(
        push &&
        inApp &&
        kinds &&
        shops &&
        push.y < inApp.y &&
        inApp.y < kinds.y &&
        kinds.y < shops.y &&
        push.x === kinds.x,
      );
    })
    .toBe(true);
  await shoot("notification-settings-390");
  await page.setViewportSize({ width: 320, height: 700 });
  await shoot("notification-settings-320");

  // Desktop: "On this device" + "In the app" on the left, "Kinds of offers" + "Your shops" on the right.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect
    .poll(async () => {
      const [push, inApp, kinds, shops] = await boxes();
      return Boolean(
        push &&
        inApp &&
        kinds &&
        shops &&
        push.x + push.width <= kinds.x &&
        Math.abs(push.y - kinds.y) < 2 &&
        inApp.y > push.y &&
        inApp.x === push.x &&
        shops.y > kinds.y &&
        shops.x === kinds.x,
      );
    })
    .toBe(true);
  await shoot("notification-settings-1440", { fullPage: false });
});

test("[P3-07] C-206: the shop's reply shows in the inbox as text and opens that feedback, in view, on the shop page", async ({
  page,
  browser,
  baseURL,
  signInAs,
}) => {
  test.setTimeout(120_000);
  const REPLY = "Sorry about the wait, Aisha. We've added a second barista.";
  const context = await newClientContext(browser, baseURL ?? "");
  try {
    const member = await context.newPage();
    const { userId } = await seed<{ userId: string }>(context.request, "session", {
      role: "customer",
      profile: true,
    });
    const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
      status: "active",
      name: "Brew & Bloom Café",
      details: true,
      programme: "sample",
      memberUserId: userId,
      visits: 2,
    });
    const { ids } = await seed<{ ids: string[] }>(page.request, "feedback", {
      shopId,
      userId,
      stars: 2,
      note: "Long wait at lunchtime.",
      count: 1,
    });
    const feedbackId = ids[0] ?? "";
    await signInAs("owner", { shopId });
    await page.goto(`/dashboard/feedback/${feedbackId}`);
    await page.getByLabel("Your reply").fill(REPLY);
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByTestId("feedback-reply")).toContainText(REPLY, { timeout: SERVER_MS });

    await member.setViewportSize({ width: 390, height: 844 });
    await member.goto("/notifications");
    const row = member.getByTestId("inbox-row").filter({ hasText: "New reply" });
    await expect(row).toContainText(REPLY);
    await row.click();
    await expect(member).toHaveURL(new RegExp(`/shops/${shopId}#feedback-${feedbackId}$`), {
      timeout: SERVER_MS,
    });
    const reply = member.locator(`#feedback-${feedbackId}`).getByTestId("own-feedback-reply");
    await expect(reply).toContainText(REPLY);
    await expect(reply).toBeInViewport();
  } finally {
    await context.close();
  }
});

/** Counts permission prompts; also lets a test stand in for the push service (no network push service in CI). */
async function watchPermission(page: Page, fake?: { p256dh: string; auth: string }): Promise<void> {
  await page.addInitScript((sub) => {
    const w = window as unknown as { __asks: number; __sub: unknown };
    w.__asks = 0;
    if (!("Notification" in window)) return;
    let permission: NotificationPermission = "default";
    Object.defineProperty(Notification, "permission", {
      get: () => permission,
      configurable: true,
    });
    Notification.requestPermission = () => {
      w.__asks += 1;
      permission = "granted";
      return Promise.resolve(permission);
    };
    if (!sub || !("PushManager" in window)) return;
    w.__sub = null;
    const make = (key: ArrayBuffer) => {
      const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${Math.random().toString(36).slice(2)}`;
      const s = {
        endpoint,
        options: { applicationServerKey: key, userVisibleOnly: true },
        toJSON: () => ({ endpoint, expirationTime: null, keys: sub }),
        unsubscribe: () => {
          w.__sub = null;
          return Promise.resolve(true);
        },
      };
      return s;
    };
    PushManager.prototype.getSubscription = () =>
      Promise.resolve(w.__sub as PushSubscription | null);
    PushManager.prototype.subscribe = (opts?: PushSubscriptionOptionsInit) => {
      const key = opts?.applicationServerKey as Uint8Array;
      w.__sub = make(
        key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer,
      );
      return Promise.resolve(w.__sub as PushSubscription);
    };
  }, fake ?? null);
}

const asks = (page: Page) => page.evaluate(() => (window as unknown as { __asks: number }).__asks);

test("[P3-07] no page asks for notification permission on load", async ({ page, signInAs }) => {
  test.setTimeout(90_000);
  await watchPermission(page);
  const me = await signInAs("customer", { profile: true });
  await memberShop(page, me.userId, 1);
  for (const path of ["/wallet", "/notifications", "/notifications/settings", "/me"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached();
    await page.waitForLoadState("networkidle");
    expect(await asks(page), path).toBe(0);
  }
});

test.describe("[P5-11] notifications on an iPhone (D14)", () => {
  test.use({ userAgent: devices["iPhone 14"].userAgent });
  const WIDTHS = [320, 390];

  test("[P5-11] in a Safari tab the Wallet and the settings show how to install the app, never a Turn on button", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    await watchPermission(page);
    const me = await signInAs("customer", { profile: true });
    await memberShop(page, me.userId, 1);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/wallet");
      const explainer = page.getByTestId("push-explainer");
      await expect(explainer.getByRole("heading")).toHaveText("Get notifications on this device");
      // Safari's own steps, as in the install guide.
      await expect(explainer.getByRole("listitem")).toHaveCount(4);
      await expect(explainer.getByTestId("push-turn-on")).toHaveCount(0);
      await explainer.scrollIntoViewIfNeeded();
      await shoot(`push-explainer-ios-tab-${String(width)}`, { fullPage: false });

      await page.goto("/notifications/settings");
      const device = page.getByTestId("push-device");
      await expect(device).toHaveAttribute("data-state", "needs-install");
      const steps = device.getByTestId("push-install-steps");
      await expect(steps).toContainText("Add to Home Screen");
      // Off, the icon opens Safari and notifications stay impossible.
      await expect(steps).toContainText("Keep Open as Web App on if you see it, then tap Add.");
      await expect(device.getByRole("button")).toHaveCount(0);
      await device.scrollIntoViewIfNeeded();
      await shoot(`push-settings-ios-tab-${String(width)}`, { fullPage: false });
    }
    expect(await asks(page)).toBe(0);
  });

  test.describe("another browser", () => {
    test.use({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
    });

    test("[P5-11] in Chrome on an iPhone the steps start with opening the page in Safari", async ({
      page,
      signInAs,
      shoot,
    }) => {
      test.setTimeout(90_000);
      const me = await signInAs("customer", { profile: true });
      await memberShop(page, me.userId, 1);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/wallet");
        const explainer = page.getByTestId("push-explainer");
        const steps = explainer.getByRole("listitem");
        await expect(steps).toHaveCount(5);
        await expect(steps.first()).toHaveText("Open this page in Safari.");
        await explainer.scrollIntoViewIfNeeded();
        await shoot(`push-explainer-ios-chrome-${String(width)}`, { fullPage: false });
      }
    });
  });

  test("[P5-11] in the installed app the Wallet offers to turn them on, and asks nothing by itself", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    // What iOS gives the installed app and Playwright's WebKit doesn't have: standalone, and the push interfaces.
    // Only their presence is read before a press; a real subscription is the real-device check's (C-208).
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { get: () => true });
      const w = window as unknown as Record<string, unknown>;
      w["PushManager"] ??= () => undefined;
      w["Notification"] ??= () => undefined;
    });
    await watchPermission(page);
    const me = await signInAs("customer", { profile: true });
    await memberShop(page, me.userId, 1);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/wallet");
      const explainer = page.getByTestId("push-explainer");
      await expect(explainer.getByRole("heading")).toHaveText("Know when your gold arrives");
      await expect(explainer.getByTestId("push-turn-on")).toBeEnabled();
      await expect(explainer.getByTestId("push-install-steps")).toHaveCount(0);
      await explainer.scrollIntoViewIfNeeded();
      await shoot(`push-explainer-ios-app-${String(width)}`, { fullPage: false });
    }
    expect(await asks(page)).toBe(0);
  });
});

test.describe("[P3-07] the push flow", () => {
  test.use({ serviceWorkers: "allow" });

  test("[P5-02] a phone that cleared the site's storage gets push back on the next visit, unasked; turned off, it stays off", async ({
    page,
    browserName,
    signInAs,
  }) => {
    test.skip(browserName !== "chromium", "push service stand-in needs Chromium's PushManager");
    test.setTimeout(120_000);
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    await watchPermission(page, {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    });
    const me = await signInAs("customer", { profile: true });
    const count = async () =>
      (
        await seed<{ count: number }>(page.request, "push-subscription-count", {
          userId: me.userId,
        })
      ).count;
    const device = page.getByTestId("push-device");
    await page.goto("/notifications/settings");
    await page.getByTestId("push-turn-on").click();
    await expect(device).toHaveAttribute("data-state", "on", { timeout: SERVER_MS });

    // From here the browser keeps the permission; the stand-in's subscription is gone with every load, as after a
    // storage clear.
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", {
        get: () => "granted",
        configurable: true,
      });
    });
    const clear = (): Promise<void> =>
      page.evaluate(async () => {
        for (const name of await caches.keys()) await caches.delete(name);
        for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
      });
    const subscribed = (): Promise<boolean> =>
      page.evaluate(() => (window as unknown as { __sub: unknown }).__sub !== null);
    await clear();
    await page.goto("/wallet");
    await expect.poll(subscribed, { timeout: SERVER_MS }).toBe(true);
    await page.waitForLoadState("networkidle");
    expect(await count()).toBe(1);
    expect(await asks(page)).toBe(0);

    // The settings say so too, also when the card was read before the subscription was back.
    await page.goto("/notifications/settings");
    await expect(device).toHaveAttribute("data-state", "on", { timeout: SERVER_MS });
    await page.getByTestId("push-turn-off").click();
    await expect(device).toHaveAttribute("data-state", "off", { timeout: SERVER_MS });
    expect(await count()).toBe(0);
    await page.goto("/wallet");
    await page.waitForLoadState("networkidle");
    expect(await subscribed()).toBe(false);
    expect(await count()).toBe(0);
  });

  test("[P5-14] on admin, view-as and public pages too: the admin's own push stays theirs, the last person's ends", async ({
    page,
    context,
    browserName,
    signInAs,
  }) => {
    test.skip(browserName !== "chromium", "push service stand-in needs Chromium's PushManager");
    test.setTimeout(120_000);
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    await watchPermission(page, {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    });
    const owner = await signInAs("owner");
    const admin = await signInAs("admin_support");
    const count = async (userId: string) =>
      (await seed<{ count: number }>(page.request, "push-subscription-count", { userId })).count;
    const subscribed = (): Promise<boolean> =>
      page.evaluate(() => (window as unknown as { __sub: unknown }).__sub !== null);
    await page.goto("/notifications/settings");
    await page.getByTestId("push-turn-on").click();
    await expect(page.getByTestId("push-device")).toHaveAttribute("data-state", "on", {
      timeout: SERVER_MS,
    });
    const key = await page.evaluate(() => {
      const sub = (window as unknown as { __sub: PushSubscription }).__sub;
      return [...new Uint8Array(sub.options.applicationServerKey as ArrayBuffer)];
    });

    // The stand-in's subscription is gone with every load; only a page that asks the server gets it back.
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", {
        get: () => "granted",
        configurable: true,
      });
    });
    for (const path of ["/legal/privacy", "/admin", `/admin/shops?q=${owner.shopCode ?? ""}`]) {
      await page.goto(path);
      await expect.poll(subscribed, { timeout: SERVER_MS, message: path }).toBe(true);
      await page.waitForLoadState("networkidle");
      expect(await count(admin.userId), path).toBe(1);
    }
    await page.getByTestId("shop-row").getByRole("link").first().click();
    await page.getByTestId("view-as-start").click();
    await expect(page.getByTestId("view-as-banner")).toBeVisible();
    await expect.poll(subscribed, { timeout: SERVER_MS }).toBe(true);
    await page.waitForLoadState("networkidle");
    expect(await count(admin.userId)).toBe(1);
    expect(await count(owner.userId)).toBe(0);

    // The phone changes hands with nothing kept on it: the browser still holds a subscription that isn't the new
    // person's, and they open only a public page.
    await context.clearCookies();
    const next = await signInAs("customer");
    await page.addInitScript((bytes) => {
      void PushManager.prototype.subscribe({ applicationServerKey: new Uint8Array(bytes) });
    }, key);
    await page.goto("/legal/privacy");
    await expect.poll(subscribed, { timeout: SERVER_MS }).toBe(false);
    expect(await count(next.userId)).toBe(0);
    expect(await asks(page)).toBe(0);
  });

  test("[P5-14] what the app still shows on the phone stays on the person's own pages and closes at sign-out", async ({
    page,
    context,
    browserName,
    signInAs,
  }) => {
    test.skip(browserName !== "chromium", "only Chromium lets a test look inside the worker");
    test.setTimeout(90_000);
    await signInAs("customer", { profile: true });
    const started = context.waitForEvent("serviceworker");
    await page.goto("/wallet");
    const worker = await started;
    // Headless Chromium never grants the notification permission, so the worker is given two showing ones.
    await worker.evaluate(() => {
      const w = globalThis as unknown as { __showing: number };
      w.__showing = 2;
      ServiceWorkerRegistration.prototype.getNotifications = () =>
        Promise.resolve(
          Array.from(
            { length: w.__showing },
            () => ({ close: () => (w.__showing -= 1) }) as unknown as Notification,
          ),
        );
    });
    const showing = () =>
      worker.evaluate(() => (globalThis as unknown as { __showing: number }).__showing);
    for (const path of ["/me", "/legal/privacy", "/me/security"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await showing(), path).toBe(2);
    }
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect.poll(showing, { timeout: SERVER_MS }).toBe(0);
  });

  test("[P3-07] explainer after points, Not now remembered, turned on from a press; a cross-origin POST to subscribe is refused (MUST 8)", async ({
    page,
    browserName,
    signInAs,
    shoot,
    baseURL,
  }) => {
    test.skip(browserName !== "chromium", "push service stand-in needs Chromium's PushManager");
    test.setTimeout(120_000);
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    await watchPermission(page, {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    });
    const me = await signInAs("customer", { profile: true });
    await memberShop(page, me.userId, 1);

    // 320 too (P3-C close D14: the explainer's evidence lacked the narrowest phone).
    const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/wallet");
      const explainer = page.getByTestId("push-explainer");
      await expect(explainer).toBeVisible();
      await explainer.scrollIntoViewIfNeeded();
      await shoot(`push-explainer-${String(width)}`, { fullPage: false });
    }
    if (home) await page.setViewportSize(home);
    expect(await asks(page)).toBe(0);
    await page.getByTestId("push-not-now").click();
    await expect(page.getByTestId("push-explainer")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("wallet-header")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("push-explainer")).toHaveCount(0);
    expect(await asks(page)).toBe(0);

    // Settings: still one press away; the browser asks only then.
    await page.goto("/notifications/settings");
    const device = page.getByTestId("push-device");
    await expect(device).toHaveAttribute("data-state", "off");
    expect(await asks(page)).toBe(0);
    const action = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        Boolean(r.headers()["next-action"]) &&
        r.postData()?.includes("fcm.googleapis.com") === true,
    );
    await page.getByTestId("push-turn-on").click();
    await expect(device).toHaveAttribute("data-state", "on", { timeout: SERVER_MS });
    expect(await asks(page)).toBe(1);
    const count = async () =>
      (
        await seed<{ count: number }>(page.request, "push-subscription-count", {
          userId: me.userId,
        })
      ).count;
    expect(await count()).toBe(1);
    await shoot("push-settings-on-1440");

    // MUST 8: the same server action posted from another origin is refused; from this origin it is taken.
    const sent = await action;
    const headers = sent.headers();
    const replay = (origin: string, endpoint: string) =>
      page.request.post(sent.url(), {
        headers: {
          "next-action": headers["next-action"] ?? "",
          "next-router-state-tree": headers["next-router-state-tree"] ?? "",
          "content-type": headers["content-type"] ?? "text/plain;charset=UTF-8",
          accept: "text/x-component",
          origin,
        },
        data: (sent.postData() ?? "").replace(
          /https:\/\/fcm\.googleapis\.com\/fcm\/send\/[\w-]+/,
          endpoint,
        ),
        maxRedirects: 0,
      });
    // Endpoints unique per run: the projects share one database, and another user's stored endpoint is a 409 (MUST 6).
    const run = randomBytes(6).toString("hex");
    const forged = await replay(
      "https://evil.example",
      `https://fcm.googleapis.com/fcm/send/e2e-forged-${run}`,
    );
    expect(forged.status()).toBeGreaterThanOrEqual(400);
    expect(await count()).toBe(1);
    const own = await replay(
      new URL(baseURL ?? "").origin,
      `https://fcm.googleapis.com/fcm/send/e2e-own-${run}`,
    );
    expect(own.status()).toBe(200);
    expect(await count()).toBe(2);
  });
});
