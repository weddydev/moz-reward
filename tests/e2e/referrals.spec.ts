import { type APIRequestContext, type Page, type Request } from "@playwright/test";
import {
  expect,
  newClientContext,
  openSignInLink,
  test,
  testApiHeaders,
  uniqueEmail,
} from "./support/test";

// P3-11 Refer a friend on the production build: a member gets their invite link on the shop page and shares it; a
// signed-out friend opens it, signs in by email link (the code kept through sign-in) and joins; the device screen
// passes; the staff approve the friend's first visit; the friend's "Points added" notice names their bonus and the
// member gets a "Friend bonus" notice. The owner's referral setting on the Loyalty programme page saves and comes back
// after a reload. Screenshots: invite card 390/320/1440, settings 320/1440 (.artifacts/screens/P3-11).

const SHOP = "Brew & Bloom Café";
const BONUS = 50;
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });
const inboxRows = (page: Page) => page.getByTestId("inbox-list").getByTestId("inbox-row");
/** An approval under 10 parallel workers on a laptop can take seconds (alone: ~0.1 s). */
const DECIDE_MS = 15_000;

async function seedShop(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ shopId: string; shopCode: string }> {
  const res = await request.post("/api/test/shop", {
    data: { status: "active", name: SHOP, programme: true, ...data },
    headers: testApiHeaders(),
  });
  expect(res.ok(), "seed shop").toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

/**
 * Counts the RSC fetches that aren't prefetches and tracks the open ones: a `reload` while the save's
 * `router.refresh()` is in flight cancels it, and WebKit logs "Failed to fetch RSC payload … Load failed" (KI-52).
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

async function noHorizontalScroll(page: Page): Promise<void> {
  // Measured once settled: Linux WebKit can hold a resize's rendering update back for seconds (KI-318, KI-10).
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      { timeout: 15_000 },
    )
    .toBeLessThanOrEqual(0);
}

test("[P3-11] share the invite link → a signed-out friend signs in and joins → first approval → both see the bonus", async ({
  page,
  browser,
  baseURL,
  mail,
  signInAs,
  shoot,
}) => {
  // Three devices, an email sign-in, a join and an approval: on frame-starved Linux WebKit well past 30 s (KI-10).
  test.setTimeout(90_000);
  const referrer = await signInAs("customer");
  const { shopId, shopCode } = await seedShop(page.request, {
    memberUserId: referrer.userId,
    referralBonus: BONUS,
  });

  // The member's shop page: the invite card names the bonus; the link is made on the tap, never on the page view.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/shops/${shopId}`);
  const card = page.getByTestId("invite-card");
  await expect(card.getByRole("heading", { name: "Invite a friend" })).toBeVisible();
  await expect(card.getByTestId("invite-bonus")).toHaveText(
    `You and your friend each get ${String(BONUS)} gold when their first visit is approved.`,
  );
  await expect(card.getByTestId("invite-link")).toHaveCount(0);
  await card.getByTestId("invite-get").click();
  const linkText = card.getByTestId("invite-link");
  await expect(linkText).toHaveText(new RegExp(`/s/${shopCode}\\?ref=[2-9A-HJKMNP-TV-Z]{10}$`));
  const invite = new URL((await linkText.textContent()) ?? "");
  const code = invite.searchParams.get("ref") ?? "";
  // The code is random, never the member ID.
  expect(code).not.toContain((referrer.memberId ?? "-").replace("-", ""));
  await expect(card.getByTestId("invite-copy")).toBeVisible();
  // A reload shows the same link (one code per membership); the shots come after it, clear of the tap's coin burst.
  await page.reload();
  await expect(linkText).toHaveText(invite.toString());
  for (const width of [390, 320, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await noHorizontalScroll(page);
    await card.scrollIntoViewIfNeeded();
    // The desktop page whole (a resize re-lays it out after any scroll made here); phones the viewport at the card.
    await shoot(`invite-card-${String(width)}`, { fullPage: width === 1440 });
  }

  // The friend: signed out on their own phone, opens the link; the code is kept through sign-in and the join.
  const friendDevice = await newClientContext(browser, baseURL ?? "");
  const team = await newClientContext(browser, baseURL ?? "");
  try {
    const friend = await friendDevice.newPage();
    await friend.setViewportSize({ width: 390, height: 844 });
    await friend.goto(`${invite.pathname}${invite.search}`);
    // The gate ends on its own 3.28 s animation; frame-starved Linux WebKit stretches it (KI-10: 15 s).
    await expect(friend.getByTestId("gilded-gate")).toBeHidden({ timeout: 15_000 });
    await friend.getByTestId("landing-collect").click();
    await expect(friend).toHaveURL(/\/sign-in\?returnTo=/);
    expect(new URL(friend.url()).searchParams.get("returnTo")).toBe(
      `/s/${shopCode}?join=1&ref=${code}`,
    );
    const email = uniqueEmail("e2e-referral");
    await friend.getByLabel("Email").fill(email);
    await friend.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(friend.getByText("Check your email")).toBeVisible();
    const link = mail.firstLink((await mail.latestTo(email)).text);
    expect(link, "sign-in link in the email").toBeTruthy();
    await openSignInLink(friend, link!);

    const sheet = friend.getByRole("dialog", { name: `Join ${SHOP}` });
    await expect(sheet).toBeVisible();
    await friend.getByLabel("Full name").fill("Ria Shah");
    await friend.getByLabel("UK mobile number").fill("07400 123458");
    await friend.getByRole("checkbox", { name: "I am 13 or over" }).check();
    await sheet.getByTestId("join-submit").click();
    await expect(friend).toHaveURL(`/shops/${shopId}?welcome=1`);

    // The worker's device screen (clean verdict; both browsers share this machine, see the hook).
    const screen = await page.request.post("/api/test/referral-screens", {
      data: { shopId },
      headers: testApiHeaders(),
    });
    expect(screen.ok()).toBe(true);
    expect(((await screen.json()) as { screened: string[] }).screened).toHaveLength(1);

    // The friend asks for their first visit's points; the staff approve it at the counter.
    await friend.getByTestId("request-points").click();
    await expect(toasts(friend)).toContainText("Request sent.");
    const staff = await team.request.post("/api/test/session", {
      data: { role: "staff", shopId },
      headers: testApiHeaders(),
    });
    expect(staff.status()).toBe(200);
    const counter = await team.newPage();
    await counter.goto("/dashboard/requests");
    await counter.getByRole("button", { name: "Approve Ria Shah" }).click();
    const form = counter.getByTestId("approve-form");
    await expect(form).toBeVisible();
    await form.getByTestId("approve-submit").click();
    await expect(toasts(counter)).toContainText("Approved: +100 gold for Ria Shah.", {
      timeout: DECIDE_MS,
    });

    // Both see the bonus: the friend's notice names it with the visit's gold; the member gets their own.
    await friend.goto("/notifications");
    // P3-14: the friend's moment (claimed as the app opens) names the bonus its pour carries.
    await expect(friend.getByTestId("celebration-gold")).toContainText("gold", { timeout: 15_000 });
    await expect(friend.getByTestId("celebration-friend-bonus")).toHaveText(
      `+${String(BONUS)} friend bonus`,
    );
    await expect(inboxRows(friend).first()).toContainText("Points added");
    await expect(inboxRows(friend).first()).toContainText(
      `${SHOP} added 100 gold, plus ${String(BONUS)} gold for joining with a friend's invite.`,
    );
  } finally {
    await friendDevice.close();
    await team.close();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/notifications");
  await expect(inboxRows(page).first()).toContainText("Friend bonus");
  await expect(inboxRows(page).first()).toContainText(
    `A friend you invited made their first visit at ${SHOP}. You got ${String(BONUS)} gold.`,
  );
});

test("[P3-11] owner: the referral setting saves, comes back after a reload, and turns off", async ({
  page,
  signInAs,
  shoot,
}) => {
  // Two resizes, two shots, two saves and a reload: on iphone14 each resize starves frames for seconds (KI-10).
  test.setTimeout(60_000);
  const { shopId } = await seedShop(page.request, {});
  await signInAs("owner", { shopId });
  await page.goto("/dashboard/loyalty");
  const settings = page.getByTestId("referral-settings");
  await expect(settings.getByRole("heading", { name: "Refer a friend" })).toBeVisible();
  const toggle = settings.getByRole("switch", { name: "Referral bonus" });
  await expect(toggle).not.toBeChecked();
  const save = settings.getByTestId("referral-save");
  await expect(save).toBeDisabled();

  await toggle.click();
  const field = settings.getByLabel("Gold for each person");
  await expect(field).toHaveValue("50");
  await field.fill("1001");
  await save.click();
  await expect(settings).toContainText(
    "Enter a whole number of gold from 1 to 1000, or turn referrals off.",
  );
  await field.fill("75");

  const rsc = trackRsc(page);
  let mark = rsc.mark();
  await save.click();
  await expect(toasts(page)).toContainText(
    "Referral bonus saved. It applies from the next approval.",
  );
  // The router queues the refresh behind the action: wait for it before the reload (KI-52).
  await rsc.refreshed(mark);
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(field).toHaveValue("75");
  await expect(save).toBeDisabled();
  // The shots come after the reload, clear of the switch's coin burst.
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await noHorizontalScroll(page);
    await settings.scrollIntoViewIfNeeded();
    await shoot(`referral-settings-${String(width)}`, { fullPage: false });
  }

  await toggle.click();
  await expect(field).toHaveCount(0);
  mark = rsc.mark();
  await save.click();
  await expect(toasts(page)).toContainText("Referrals turned off.");
  await rsc.refreshed(mark);
  await page.reload();
  await expect(toggle).not.toBeChecked();
});
