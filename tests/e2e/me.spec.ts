import AxeBuilder from "@axe-core/playwright";
import {
  AXE_TAGS,
  expect,
  newClientContext,
  openSignInLink,
  test,
  testApiHeaders,
} from "./support/test";
import type { APIRequestContext, Page, Request } from "@playwright/test";

/**
 * P5-01 step D (DESIGN §15 screen 12; PRODUCT §17; plan docs/plans/p5-01.md §5): Me with its profile header, stats and
 * menu; Edit profile; Privacy and data (a copy of their data); the deletion confirm; the public `/delete-account` and
 * `/help`. Journey 12 deletes an account from `/delete-account` signed out and checks every device is signed out.
 * C-220: the 18+ age sheet's links resolve. C-55: per-shop marketing consent toggles from Me's settings.
 */

type SessionResponse = { user: { email: string } } | null;

async function seed<T>(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`/api/test/${path}`, { data, headers: testApiHeaders() });
  expect(res.status(), path).toBe(200);
  return (await res.json()) as T;
}

/** A shop the customer belongs to, with `visits` approved visits (gold). */
const memberShop = (page: Page, userId: string, visits = 0): Promise<{ shopId: string }> =>
  seed(page.request, "shop", {
    status: "active",
    name: "Brew & Bloom Café",
    programme: true,
    memberUserId: userId,
    visits,
  });

const session = async (request: APIRequestContext): Promise<SessionResponse> =>
  (await (await request.get("/api/auth/get-session")).json()) as SessionResponse;

/**
 * Runs `act` (a press that calls a server action) and waits until the action's POST has finished streaming and, with
 * `refresh`, until the `router.refresh()` it queues has started and finished: a reload before then cancels a fetch,
 * which WebKit raises as "Load failed" (KI-52). Nav-link prefetches are left out (they restart on their own).
 */
async function settled(page: Page, act: () => Promise<void>, refresh = false): Promise<void> {
  const open = new Set<Request>();
  let refreshes = 0;
  const tracked = (r: Request): boolean =>
    r.resourceType() === "fetch" &&
    r.headers()["next-router-prefetch"] === undefined &&
    (r.method() === "POST" || r.url().includes("_rsc="));
  const start = (r: Request): void => {
    if (!tracked(r)) return;
    open.add(r);
    if (r.method() === "GET") refreshes += 1;
  };
  const end = (r: Request): void => {
    open.delete(r);
  };
  page.on("request", start);
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  try {
    const posted = page.waitForEvent("requestfinished", (r) => r.method() === "POST");
    await act();
    await posted;
    await expect
      .poll(() => open.size === 0 && (!refresh || refreshes > 0), { timeout: 10_000 })
      .toBe(true);
  } finally {
    page.off("request", start);
    page.off("requestfinished", end);
    page.off("requestfailed", end);
  }
}

/** axe on the whole page: no serious or critical violation (brief: Me, export, deletion, `/delete-account`, help). */
async function axeClean(page: Page, exclude: readonly string[] = []): Promise<void> {
  // Controls are disabled (dimmed) until React owns the page: scan the hydrated page only.
  await page.waitForFunction(
    () =>
      document.documentElement.hasAttribute("data-hydrated") &&
      !document.querySelector("[data-hydrating]"),
    undefined,
    { timeout: 10_000 },
  );
  // Settled colours only, as the guard's closing scan: no finite animation or transition still running (a field
  // label's colour transition read mid-way is a false contrast failure); capped at 8 s like the guard.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const cap = setTimeout(resolve, 8000);
        const check = (): void => {
          const busy = document
            .getAnimations()
            .some(
              (a) =>
                a.effect?.getComputedTiming().iterations !== Infinity &&
                (a.playState === "running" || a.pending),
            );
          if (busy) requestAnimationFrame(check);
          else {
            clearTimeout(cap);
            resolve();
          }
        };
        requestAnimationFrame(check);
      }),
  );
  let builder = new AxeBuilder({ page }).withTags(AXE_TAGS).exclude(".m-toast");
  for (const selector of exclude) builder = builder.exclude(selector);
  const axe = await builder.analyze();
  expect(
    axe.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

/** True on the WebKit projects (webkit, iphone14), where a live resize is skipped (KI-104). */
const isWebKit = (page: Page): boolean =>
  page.context().browser()?.browserType().name() !== "chromium";

/** Screenshots at 320, 390 and 1440 (CLAUDE.md §4), each after checking there is no sideways scroll. */
async function shootSizes(
  page: Page,
  shoot: (n: string, o?: { fullPage?: boolean }) => Promise<string>,
  name: string,
): Promise<void> {
  // KI-104: live resizes on Chromium only; Linux WebKit holds back the media-query switch past the budget, so the
  // WebKit projects shoot the size they loaded at (iphone14 is the phone layout, webkit the desktop one).
  if (isWebKit(page)) {
    await shoot(`${name}-${String(page.viewportSize()?.width ?? 0)}`, { fullPage: true });
    return;
  }
  const start = page.viewportSize();
  for (const [w, h] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.mouse.move(w - 1, 1);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`${name}-${String(w)}`, { fullPage: true });
  }
  if (start) await page.setViewportSize(start);
}

test("[J12][P5-01] /delete-account signed out → email sign-in → confirm → signed out everywhere", async ({
  page,
  browser,
  baseURL,
  mail,
  shoot,
}) => {
  test.setTimeout(120_000);
  // The customer's phone: signed in, a member with gold (another browser).
  const phoneContext = await newClientContext(browser, baseURL ?? "");
  const phone = await phoneContext.newPage();
  const signedIn = await phone.request.post("/api/test/session", {
    data: { role: "customer" },
    headers: testApiHeaders(),
  });
  expect(signedIn.status()).toBe(200);
  const me = (await signedIn.json()) as { userId: string; email: string };
  await memberShop(phone, me.userId, 2);
  await phone.goto("/me");
  await expect(phone.getByTestId("me-stat-shops")).toHaveText("1");

  // Any browser, signed out (Google Play's deletion link).
  const res = await page.goto("/delete-account");
  expect(res?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Delete your Moz Rewards account" }),
  ).toBeVisible();
  await expect(page.getByTestId("deletion-explainer")).toContainText("What is deleted");
  await expect(page.getByTestId("deletion-explainer")).toContainText("What we keep");
  // Email link only (WebViews block Google sign-in).
  await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(0);
  await axeClean(page);
  await shootSizes(page, shoot, "delete-account-signed-out");

  await page.getByLabel("Email").fill(me.email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  const link = mail.firstLink((await mail.latestTo(me.email)).text);
  expect(link, "sign-in link in the email").toBeTruthy();
  await openSignInLink(page, link ?? "");
  await expect(page).toHaveURL(/\/me\/privacy\/delete$/);

  // The confirm: unredeemed rewards named, a required tick, then the button.
  await expect(page.getByTestId("delete-unredeemed")).toBeVisible();
  await expect(page.getByTestId("deletion-explainer")).toContainText("can't be undone");
  await axeClean(page);
  await shootSizes(page, shoot, "delete-confirm");
  await page.getByTestId("delete-confirm").click();
  await expect(page.getByText("Tick the box to confirm you understand.")).toBeVisible();
  expect((await session(phone.request))?.user.email).toBe(me.email); // nothing happened yet
  await page.getByRole("checkbox", { name: /I understand that my account/ }).check();
  await page.getByTestId("delete-confirm").click();
  await expect(page).toHaveURL(/\/delete-account\/done$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Your account is being deleted" }),
  ).toBeVisible();
  await shootSizes(page, shoot, "delete-done");

  // Signed out on both devices at once.
  expect(await session(page.request)).toBeNull();
  expect(await session(phone.request)).toBeNull();
  // A fresh tab: the open one holds the live stream, which sees the session end and takes the tab to sign-in by itself
  // (by design), and that navigation can cut a `goto` on it (KI-233).
  const nextTab = await phoneContext.newPage();
  await nextTab.goto("/me");
  await expect(nextTab).toHaveURL(/\/sign-in/);
  await phoneContext.close();
});

test("[P5-01] /delete-account: a signed-in customer goes straight to the confirm; a shop team account is told to ask support", async ({
  page,
  browser,
  baseURL,
  signInAs,
}) => {
  await signInAs("customer");
  await page.goto("/delete-account");
  await expect(page).toHaveURL(/\/me\/privacy\/delete$/);
  await expect(page.getByTestId("delete-confirm")).toBeVisible();

  const staffContext = await newClientContext(browser, baseURL ?? "");
  const staffPage = await staffContext.newPage();
  const res = await staffPage.request.post("/api/test/session", {
    data: { role: "staff" },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  await staffPage.goto("/delete-account");
  await expect(staffPage.getByTestId("delete-account-team")).toContainText(
    "ask Moz Rewards support",
  );
  await expect(staffPage.getByTestId("delete-account-sign-in")).toHaveCount(0);
  await staffContext.close();
});

// One test per page: three sizes of both outlast one test's time limit on a busy laptop.
for (const [path, testId] of [
  ["/delete-account", "delete-account-team"],
  ["/me/privacy/delete", "delete-team"],
] as const) {
  test(`[P5-01] ${path}: a shop's only owner is told to transfer or close it first, and nothing is deleted`, async ({
    page,
    signInAs,
    shoot,
  }) => {
    const me = await signInAs("owner");
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByTestId(testId)).toContainText(
      "You're the only owner of a shop. Transfer ownership or close the shop first",
    );
    await expect(page.getByTestId("delete-confirm")).toHaveCount(0);
    // Still signed in: nothing was revoked.
    expect((await session(page.request))?.user.email).toBe(me.email);
    await shootSizes(page, shoot, `${testId}-owner`);
  });
}

test("[P5-01] the confirm asks for a fresh sign-in when the last one is over 15 minutes old", async ({
  page,
  signInAs,
}) => {
  const me = await signInAs("customer");
  await seed(page.request, "age-sessions", { userId: me.userId, createdAgoMs: 20 * 60_000 });
  await page.goto("/me/privacy/delete");
  const panel = page.getByTestId("fresh-sign-in");
  await expect(panel).toContainText("please sign in again to delete your account");
  // The account's own email, shown and not editable; no Delete button until signed in again.
  await expect(panel.getByLabel("Email")).toHaveValue(me.email);
  await expect(panel.getByLabel("Email")).toHaveAttribute("readonly", "");
  await expect(page.getByTestId("delete-confirm")).toHaveCount(0);
});

test("[P5-01] Me: profile header, stats and menu", async ({ page, signInAs }) => {
  const me = await signInAs("customer");
  await memberShop(page, me.userId, 2);
  await page.goto("/me");
  await expect(page.getByTestId("me-profile")).toBeVisible();
  await expect(page.getByTestId("me-stat-shops")).toHaveText("1");
  await expect(page.getByTestId("me-stat-gold")).not.toHaveText("0");
  for (const name of [
    "Edit profile",
    "Signed-in devices",
    "Privacy and data",
    "Saved offers",
    "Notifications and offers",
    "Help and policies",
  ]) {
    await expect(page.getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await axeClean(page);
});

// Its own test: the scan above and three sizes of full-page shots together outlast one test's time limit.
test("[P5-01] Me: layout at 320, 390 and 1440", async ({ page, signInAs, shoot }) => {
  const me = await signInAs("customer");
  await memberShop(page, me.userId, 2);
  await page.goto("/me");
  await expect(page.getByTestId("me-profile")).toBeVisible();
  await expect(page.getByTestId("me-stat-shops")).toHaveText("1");
  await shootSizes(page, shoot, "me");

  // Desktop: profile and card on the left, the menu on the right (DESIGN §15 screen 12). A live resize, so Chromium
  // only (KI-104); desktop1440 loads at that size.
  if (isWebKit(page)) return;
  await page.setViewportSize({ width: 1440, height: 900 });
  const profile = await page.getByTestId("me-profile").boundingBox();
  const account = await page.getByTestId("me-account").boundingBox();
  expect(profile && account && profile.x < account.x).toBe(true);
});

test("[P5-01] Edit profile saves the name and birthday", async ({ page, signInAs, shoot }) => {
  await signInAs("customer");
  await page.goto("/me");
  await page.getByTestId("me-edit-profile").click();
  await expect(page).toHaveURL(/\/me\/profile$/);
  const name = page.getByLabel("Full name");
  await expect(name).not.toHaveValue("");
  await expect(name).toBeEnabled();
  // KI-260 (fixed in step F): the empty Day and Month selects are scanned too.
  await axeClean(page);
  await shootSizes(page, shoot, "me-profile");
  await name.fill("Priya Edited");
  // The test customer has no phone yet; a UK mobile is required (join rules). A fresh sign-in may set it.
  await page.getByLabel("UK mobile number").fill("07400 123456");
  await page.getByLabel("Day").selectOption("14");
  await page.getByLabel("Month").selectOption("2");
  await settled(
    page,
    async () => {
      await page.getByTestId("profile-save").click();
      await expect(page.getByTestId("profile-status")).toHaveText("Your profile is saved.");
    },
    true,
  );
  await page.reload();
  await expect(page.getByLabel("Full name")).toHaveValue("Priya Edited");
  await expect(page.getByLabel("Day")).toHaveValue("14");
  await expect(page.getByLabel("UK mobile number")).toHaveValue("07400 123456");
});

test("[P5-14] Edit profile: a team member's phone change asks for the staff sign-in, a customer's for the email link", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(60_000);
  const changePhone = async (): Promise<void> => {
    await page.goto("/me/profile");
    await page.getByLabel("UK mobile number").fill("07400 123457");
    await page.getByTestId("profile-save").click();
    await expect(page.getByTestId("fresh-sign-in")).toContainText(
      "please sign in again to change your mobile number",
    );
  };
  const customer = await signInAs("customer");
  await seed(page.request, "age-sessions", { userId: customer.userId, createdAgoMs: 20 * 60_000 });
  await changePhone();
  const panel = page.getByTestId("fresh-sign-in");
  await expect(panel.getByLabel("Email")).toHaveValue(customer.email);

  // A customer who is also on a shop's team.
  const both = await signInAs("customer", { extraShops: 1 });
  await seed(page.request, "age-sessions", { userId: both.userId, createdAgoMs: 20 * 60_000 });
  // A game score that never reached us: the sign-out deletes it, so the panel says so first.
  const waiting = `moz.game.pending.${both.userId}`;
  await page.evaluate((key) => {
    localStorage.setItem(key, "{}");
  }, waiting);
  await changePhone();
  await expect(panel).toContainText("hasn't been sent yet");
  await expect(panel.getByLabel("Email")).toHaveCount(0);
  const go = panel.getByRole("button", { name: "Go to staff sign-in" });
  await expect(go).toBeEnabled();
  await axeClean(page);
  await shootSizes(page, shoot, "me-profile-team-sign-in");
  await go.click();
  await expect(page).toHaveURL(/\/staff\/sign-in\?returnTo=%2Fme%2Fprofile$/);
  await expect(page.getByRole("heading", { level: 1, name: "Staff sign in" })).toBeVisible();
  expect(await session(page.request)).toBeNull();
  expect(await page.evaluate((key) => localStorage.getItem(key), waiting)).toBeNull();
});

test("[P5-01] Privacy and data: asking for a copy shows it being prepared, once", async ({
  page,
  signInAs,
  shoot,
}) => {
  // Four loads, three resizes and full-page shots: a loaded Linux WebKit shard starves frames past 30 s (KI-10).
  test.setTimeout(60_000);
  await signInAs("customer");
  await page.goto("/me/privacy");
  await expect(page.getByRole("heading", { level: 1, name: "Privacy and data" })).toBeVisible();
  await axeClean(page);
  await shootSizes(page, shoot, "me-privacy");
  await expect(page.getByTestId("privacy-export-ask")).toHaveText("Download my data");
  await page.getByTestId("privacy-export-ask").click();
  await expect(page.getByTestId("privacy-export-pending")).toContainText(
    "We're preparing your copy",
  );
  await expect(page.getByTestId("privacy-export-ask")).toHaveCount(0);
  await page.goto("/me");
  await expect(page.getByTestId("me-export-pending")).toBeVisible();
  await page.goto("/me/privacy");
  await page.getByTestId("privacy-delete-link").click();
  await expect(page).toHaveURL(/\/me\/privacy\/delete$/);
});

test("[P5-01] Signed-in devices: sign out everywhere else keeps this device", async ({
  page,
  browser,
  baseURL,
  signInAs,
  mail,
}) => {
  const me = await signInAs("customer");
  // A second session for the same account, in another browser.
  const other = await newClientContext(browser, baseURL ?? "");
  const phone = await other.newPage();
  await phone.goto("/sign-in");
  await phone.getByLabel("Email").fill(me.email);
  await phone.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(phone.getByText("Check your email")).toBeVisible();
  await openSignInLink(phone, mail.firstLink((await mail.latestTo(me.email)).text) ?? "");
  await expect(phone).toHaveURL(/\/wallet$/); // openSignInLink returns at the press: the session exists once it lands (KI-365)
  expect((await session(phone.request))?.user.email).toBe(me.email);

  await page.goto("/me/security");
  await page.getByRole("button", { name: "Sign out everywhere else" }).click();
  await expect(
    page.getByRole("region", { name: "Signed-in devices" }).getByRole("status"),
  ).toHaveText("Signed out of 1 other device.");
  await expect(page.getByRole("button", { name: "Sign out everywhere else" })).toHaveCount(0);
  expect(await session(phone.request)).toBeNull();
  expect((await session(page.request))?.user.email).toBe(me.email);
  await other.close();
});

test("[P5-01] Help: the questions open, the policy pages and the delete page are linked", async ({
  page,
  shoot,
}) => {
  const res = await page.goto("/help");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  const q = page.getByTestId("help-delete");
  await q.getByText("How do I delete my account?").click();
  await expect(q).toContainText("finished within one month");
  const policies = page.getByRole("navigation", { name: "Policies" });
  await expect(policies.getByRole("link", { name: "Privacy Policy", exact: true })).toHaveAttribute(
    "href",
    "/privacy",
  );
  await expect(
    policies.getByRole("link", { name: "Delete your account", exact: true }),
  ).toHaveAttribute("href", "/delete-account");
  await axeClean(page);
  await shootSizes(page, shoot, "help");
});

test("[P5-01] C-220: the 18+ age sheet's privacy and delete-account links open their pages", async ({
  page,
  signInAs,
}) => {
  const me = await signInAs("customer");
  await memberShop(page, me.userId);
  await page.goto("/me");
  await page.getByTestId("me-age-open").click();
  const sheet = page.getByRole("dialog", { name: "Confirm you're 18 or over" });
  await expect(sheet).toBeVisible();
  const privacy = sheet.getByRole("link", { name: "How we use your data" });
  await expect(privacy).toHaveAttribute("href", "/privacy");
  const privacyRes = await page.request.get("/privacy");
  expect(privacyRes.status()).toBe(200);

  // Under 13: the refusal names the delete-account page.
  const year = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric" }).format(),
  );
  const form = sheet.getByTestId("age-form");
  await form.getByTestId("age-month").selectOption("1");
  await form.getByTestId("age-year").selectOption(String(year - 10));
  await form.getByTestId("age-submit").click();
  await form.getByTestId("age-submit").click();
  const del = page.getByTestId("age-under-13").getByRole("link", {
    name: "How to delete your account",
  });
  await expect(del).toHaveAttribute("href", "/delete-account");
  await del.click();
  await expect(page).toHaveURL(/\/me\/privacy\/delete$/);
  await expect(page.getByTestId("delete-confirm")).toBeVisible();
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
});

test("[P5-01] C-55: a shop's offers switch in Me → Notifications and offers turns marketing off and on", async ({
  page,
  signInAs,
}) => {
  const me = await signInAs("customer");
  await memberShop(page, me.userId);
  await page.goto("/me");
  await page
    .getByTestId("me-settings")
    .getByRole("link", { name: /Notifications and offers/ })
    .click();
  await expect(page).toHaveURL(/\/notifications\/settings$/);
  const consent = page
    .getByTestId("notification-shops")
    .getByRole("checkbox", { name: /Get offers and news from Brew & Bloom Café/ })
    .or(
      page
        .getByTestId("notification-shops")
        .getByRole("switch", { name: /Get offers and news from Brew & Bloom Café/ }),
    );
  // The switch moves at once (optimistic); the reload waits for the server action to finish (KI-52).
  const toggle = (): Promise<void> => settled(page, () => consent.click());
  const before = await consent.isChecked();
  await toggle();
  await expect(consent).toBeChecked({ checked: !before });
  await page.reload();
  await expect(consent).toBeChecked({ checked: !before });
  await toggle();
  await expect(consent).toBeChecked({ checked: before });
  await page.reload();
  await expect(consent).toBeChecked({ checked: before });
});

test("[P5-01] C-314: a complaint about my data from Privacy and data is listed, and support acknowledges it", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  await signInAs("customer");
  await page.goto("/me/privacy");
  await page.getByTestId("privacy-complaint-link").click();
  await expect(page).toHaveURL(/\/me\/privacy\/complaint$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Make a complaint about my data" }),
  ).toBeVisible();
  await axeClean(page);
  await shootSizes(page, shoot, "me-complaint");

  // Too short first: the form says so and nothing is sent.
  await page.getByTestId("complaint-send").click();
  await expect(page.getByText("Please choose what it's about.")).toBeVisible();
  await page.getByTestId("complaint-about").selectOption("marketing");
  await page.getByTestId("complaint-details").fill("Too short");
  await page.getByTestId("complaint-send").click();
  await expect(page.getByText(/Please tell us a little more/)).toBeVisible();

  await page
    .getByTestId("complaint-details")
    .fill("I said no to marketing in the shop, but I still get offer emails every week.");
  await settled(page, async () => {
    await page.getByTestId("complaint-send").click();
    await expect(page.getByTestId("complaint-sent")).toBeVisible();
  });
  const reference = (await page.getByTestId("complaint-reference").innerText()).trim();
  expect(reference).toMatch(/^[0-9A-F]{8}$/);
  await axeClean(page);
  await shootSizes(page, shoot, "me-complaint-sent");

  await page.getByTestId("complaint-back").click();
  await expect(page).toHaveURL(/\/me\/privacy$/);
  await expect(page.getByTestId("privacy-complaints")).toContainText(reference);
  await expect(page.getByTestId("privacy-complaints")).toContainText("Received");
  await axeClean(page);
  await shootSizes(page, shoot, "me-privacy-complaints");

  // Support sees it in the queue (never its text there), opens it and marks it acknowledged.
  await signInAs("admin_support");
  await page.goto("/admin/customers/requests");
  const row = page.getByTestId("open-complaint").filter({ hasText: reference });
  await expect(row).toBeVisible();
  await expect(page.getByTestId("complaints-list")).not.toContainText("offer emails every week");
  await axeClean(page);
  for (const [w, h] of [
    [320, 640],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await shoot(`admin-complaints-${String(w)}`, { fullPage: true });
  }
  await row.getByRole("link").click();
  await expect(page).toHaveURL(/\/admin\/customers\/complaints\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("complaint-text")).toContainText("offer emails every week");
  await axeClean(page);
  for (const [w, h] of [
    [320, 640],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await shoot(`admin-complaint-${String(w)}`, { fullPage: true });
  }
  await page.getByTestId("complaint-acknowledge").click();
  await settled(
    page,
    async () => {
      await page.getByTestId("complaint-ack-confirm").click();
      await expect(page.getByTestId("complaint-acknowledge")).toHaveCount(0);
    },
    true,
  );
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Acknowledged");
});
