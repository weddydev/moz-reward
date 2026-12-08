import { londonWall } from "@/lib/time";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Page, Request } from "@playwright/test";

// P3-09 Happy hour gold on the production build. Journey 7: a request asked inside a window that has since ended is
// approved after the end and still gets the multiplier (the server's `requested_at` decides); one asked after the
// end doesn't. The "Happy hour now" badge shows on the member's wallet card and at the counter while a window runs
// and goes at its end without a reload (the page clock jumps past it). The owner's editor refuses an overlap as you
// type, allows touching ends and saves a programme version. Screenshots: editor 320/1440, badge 390
// (.artifacts/screens/P3-09).

const MIN = 60_000;
const DAY_END = 23 * 60 + 59;
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });
/** An approval under 10 parallel workers on a laptop can take seconds (alone: ~0.1 s). */
const DECIDE_MS = 15_000;

/** UK wall clock of an instant: ISO weekday (1 = Monday) and minutes since midnight. */
function ukWall(ms: number): { day: number; minutes: number } {
  const wall = new Date(londonWall(ms));
  return {
    day: ((wall.getUTCDay() + 6) % 7) + 1,
    minutes: wall.getUTCHours() * 60 + wall.getUTCMinutes(),
  };
}
const hhmm = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * Counts the RSC fetches that aren't prefetches and tracks the open ones: a `reload` while the save's
 * `router.refresh()` is in flight cancels it, and WebKit logs "Failed to fetch RSC payload … Load failed", which the
 * console guard fails (KI-52; CI 47661982663 on webkit + iphone14).
 */
function trackRsc(page: Page): { mark: () => number; refreshed: (mark: number) => Promise<void> } {
  const open = new Set<Request>();
  let started = 0;
  page.on("request", (r) => {
    if (!r.url().includes("_rsc=")) return;
    open.add(r);
    if (!r.headers()["next-router-prefetch"]) started += 1;
  });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  return {
    mark: () => started,
    refreshed: async (mark) => {
      await expect.poll(() => started > mark && open.size === 0, { timeout: 15_000 }).toBe(true);
    },
  };
}

type Window = { day: number; start: string; end: string; percent: 150 | 200 | 300 };

async function seedShop(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ shopId: string }> {
  const res = await request.post("/api/test/shop", {
    data: { status: "active", name: "Brew & Bloom Café", programme: "sample", ...data },
    headers: testApiHeaders(),
  });
  expect(res.ok(), "seed shop").toBe(true);
  return (await res.json()) as { shopId: string };
}

const happyHours = (windows: Window[]) => ({ paused: false, notify: false, windows });

test("[J7][P3-09] a request asked before the window's end and approved after it gets the multiplier; one asked after doesn't", async ({
  page,
  signInAs,
}) => {
  // Asked 90 minutes ago (a minute more if that is 23:59 UK, so the window can end after it on the same day);
  // the window runs 30 minutes either side, so it ended an hour ago and none runs now.
  let ago = 90;
  if (ukWall(Date.now() - ago * MIN).minutes === DAY_END) ago += 2;
  const asked = ukWall(Date.now() - ago * MIN);
  const window: Window = {
    day: asked.day,
    start: hhmm(Math.max(0, asked.minutes - 30)),
    end: hhmm(Math.min(DAY_END, asked.minutes + 30)),
    percent: 200,
  };
  const { shopId } = await seedShop(page.request, {
    happyHours: happyHours([window]),
    requestsAgoMinutes: [ago, 1],
  });
  await signInAs("owner", { shopId });
  await page.goto("/dashboard/requests");
  await expect(page.getByRole("heading", { level: 1, name: "Requests" })).toBeVisible();
  // No window runs now: no badge at the counter.
  await expect(page.getByTestId("happy-hour-badge")).toHaveCount(0);
  await expect(page.getByTestId("request-row")).toHaveCount(2);

  // Asked inside the window, approved after its end: 2× the visit's 100 gold.
  await page.getByRole("button", { name: "Approve Member 1" }).click();
  const form = page.getByTestId("approve-form");
  await expect(form).toBeVisible();
  await expect(form).toContainText("Includes happy hour 2× gold.");
  await form.getByTestId("approve-submit").click();
  await expect(toasts(page)).toContainText("Approved: +200 gold for Member 1.", {
    timeout: DECIDE_MS,
  });
  await page.getByTestId("approve-printed").getByTestId("approve-done").click();

  // Asked a minute ago, after the end: the plain 100 gold.
  await page.getByRole("button", { name: "Approve Member 2" }).click();
  await expect(form).toBeVisible();
  await expect(form).not.toContainText("happy hour");
  await form.getByTestId("approve-submit").click();
  await expect(toasts(page)).toContainText("Approved: +100 gold for Member 2.", {
    timeout: DECIDE_MS,
  });
});

test("[P3-09] 'Happy hour now' on the wallet card and at the counter while a window runs; gone at its end without a reload", async ({
  page,
  browser,
  baseURL,
  shoot,
}) => {
  const now = ukWall(Date.now());
  // The window ends 2 minutes on, the same UK day: in the day's last minute there is no such window.
  test.skip(now.minutes >= DAY_END, "no same-day window can end after 23:59 UK");
  const end = Math.min(DAY_END, now.minutes + 2);
  const window: Window = {
    day: now.day,
    start: hhmm(Math.max(0, now.minutes - 30)),
    end: hhmm(end),
    percent: 200,
  };
  // The member on this page (its clock can jump to the window's end); the team on a second device.
  const session = await page.request.post("/api/test/session", {
    data: { role: "customer" },
    headers: testApiHeaders(),
  });
  expect(session.status()).toBe(200);
  const { userId } = (await session.json()) as { userId: string };
  const { shopId } = await seedShop(page.request, {
    happyHours: happyHours([window]),
    memberUserId: userId,
    member: { purchaseCount: 3, progressGold: 300, lastVisitDaysAgo: 0 },
  });
  // P3-D close QA Q2: a second card, visited longer ago, so the wallet stacks on a phone with the happy-hour card
  // first (most recent visit) and partly covered by the one in front of it.
  await seedShop(page.request, {
    name: "Pedal & Co.",
    memberUserId: userId,
    member: { purchaseCount: 1, progressGold: 100, lastVisitDaysAgo: 5 },
  });
  const team = await newClientContext(browser, baseURL ?? "");
  try {
    // The counter: the header says so, with the multiplier.
    const staff = await team.request.post("/api/test/session", {
      data: { role: "staff", shopId },
      headers: testApiHeaders(),
    });
    expect(staff.status()).toBe(200);
    const counter = await team.newPage();
    await counter.goto("/dashboard/requests");
    await expect(counter.getByTestId("happy-hour-badge")).toHaveText("Happy hour now · 2×");
  } finally {
    await team.close();
  }

  await page.clock.install({ time: new Date() });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wallet");
  const card = page.getByTestId("wallet-card").first();
  const badge = card.getByTestId("happy-hour-badge");
  // P3-14 (P3-D close Q2 follow-up): compact on the card, the bolt and "2×", so the shop's name keeps its room;
  // the words stay for assistive tech (the card link's description below).
  await expect(badge).toHaveText("Happy hour now · 2×");
  await expect(badge.getByText("Happy hour now ·")).toHaveClass(/sr-only/);
  expect((await badge.boundingBox())?.width ?? Infinity).toBeLessThan(72);
  // P3-D close QA Q2: in the phone stack only each card's top strip shows, so the badge sits there, never under the
  // card in front (the point at its centre belongs to the badge itself).
  await badge.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      badge.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit !== null && el.contains(hit);
      }),
    )
    .toBe(true);
  // The card link's label is fixed; the badge is its description.
  const describedBy = await card.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy ?? ""}"]`)).toContainText("Happy hour now");
  await shoot("happy-hour-badge-390", { fullPage: false });
  const endsInMs = (end - now.minutes) * MIN - (Date.now() % MIN);
  await page.clock.fastForward(endsInMs + 1_500);
  await expect(badge).toHaveCount(0);
  expect(page.url()).toMatch(/\/wallet$/);
});

test("[P3-09] owner: windows editor refuses an overlap as you type, allows touching ends, saves a version", async ({
  page,
  signInAs,
  shoot,
}) => {
  // Two resizes, two shots, a save and a reload: on iphone14 each resize starves frames for seconds (KI-10).
  test.setTimeout(60_000);
  const { shopId } = await seedShop(page.request, {});
  await signInAs("owner", { shopId });
  await page.goto("/dashboard/loyalty");
  const editor = page.getByTestId("happy-hour-editor");
  await expect(editor.getByTestId("happy-hour-empty")).toHaveText("No happy hours yet.");
  const save = editor.getByTestId("happy-hour-save");
  await expect(save).toBeDisabled();

  // The first row: Monday 15:00–17:00 at 2×; the second, moved to Monday 16:00–18:00, overlaps it.
  await editor.getByRole("button", { name: "Add a window" }).click();
  await editor.getByRole("button", { name: "Add a window" }).click();
  const rows = editor.getByTestId("happy-hour-window");
  await expect(rows).toHaveCount(2);
  const second = rows.nth(1);
  await second.getByLabel("Day", { exact: true }).selectOption("1");
  await second.getByLabel("Starts", { exact: true }).fill("16:00");
  await second.getByLabel("Ends", { exact: true }).fill("18:00");
  await expect(second).toContainText("This overlaps 3pm–5pm on the same day.");
  await expect(save).toBeDisabled();

  // Touching ends are fine: 17:00–18:00 right after 15:00–17:00.
  await second.getByLabel("Starts", { exact: true }).fill("17:00");
  await expect(second).not.toContainText("overlaps");
  await second.getByRole("radio", { name: "1.5×" }).click();
  await expect(save).toBeEnabled();

  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    // Measured once settled: the decorative layers follow a live resize when the page's ResizeObservers run, and
    // Linux WebKit can hold that rendering update back for seconds (KI-318, KI-10): the 15 s end-state limit.
    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        { timeout: 15_000 },
      )
      .toBeLessThanOrEqual(0);
    await editor.scrollIntoViewIfNeeded();
    await shoot(`happy-hour-editor-${String(width)}`, { fullPage: false });
  }

  const rsc = trackRsc(page);
  const mark = rsc.mark();
  await save.click();
  await expect(toasts(page)).toContainText("Happy hours saved. They apply from now.");
  // The router queues the refresh behind the action: wait for it to start and finish before the reload (KI-52).
  await rsc.refreshed(mark);
  // The saved version comes back from the server: both windows, the save button idle again.
  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1).getByLabel("Starts", { exact: true })).toHaveValue("17:00");
  await expect(save).toBeDisabled();
});

test("[P3-09] staff can't open the windows editor (owner only)", async ({ page, signInAs }) => {
  const { shopId } = await seedShop(page.request, {});
  await signInAs("staff", { shopId });
  const res = await page.goto("/dashboard/loyalty");
  expect(res?.status()).toBe(403);
  await expect(page.getByTestId("happy-hour-editor")).toHaveCount(0);
});
