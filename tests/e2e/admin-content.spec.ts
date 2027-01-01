import { expectTabFocusClearOfDock } from "./support/occlusion";
import { trackRsc } from "./support/rsc";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Page } from "@playwright/test";

/**
 * P4-09 step F on the production build (plan docs/plans/p4-09.md §5, §6 "UI"): the Content settings editor cards. The
 * admin owner adds a review chip and a customer's review sheet offers it; the owner and a moderator see every card at
 * 320 and 1440 (.artifacts/screens/P4-09), the moderator's Stack the Gold card read-only. Each card's validation,
 * counts, disabled remove and "Changed elsewhere": src/features/admin/content/content-editor-cards.test.tsx; every
 * server rule: tests/integration/content-settings-admin.test.ts; who may do what: tests/authz/content.authz.test.ts.
 *
 * `review_chips` is one list for the whole run, and the five projects run this spec at once (KI-211): each project
 * adds only its own `Test chip <tag> …` chip (letters only: chip labels refuse digits, NOTE 14), first dropping its own
 * earlier ones through the test hook (removing in the editor retires a chip, so they would pile up to the 200 cap), and
 * saves again from a fresh page when another project's save got in first ("Changed elsewhere").
 */

const SERVER_MS = 15_000;
const SIZES = [
  [320, 844],
  [1440, 900],
] as const;

async function post(request: APIRequestContext, action: string, data: unknown): Promise<unknown> {
  const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return res.json();
}

/** The project's name in letters only ("desktop1440" → "desktopbeea"), for the chip label and the hook. */
const projectTag = (): string =>
  test
    .info()
    .project.name.toLowerCase()
    .replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")
    .replace(/[^a-z]/g, "")
    .slice(0, 12);

/** Random consonants: no digits, and never a word the chip rule refuses ("free", "star"). */
const letters = (n: number): string =>
  Array.from({ length: n }, () => "bcdghjkmnpqvwxz"[Math.floor(Math.random() * 15)]).join("");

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

async function openContent(page: Page): Promise<void> {
  await page.goto("/admin/content");
  await expect(page.getByRole("heading", { level: 1, name: "Content settings" })).toBeVisible();
  // KI-20: act only once React owns the fields.
  await expect(page.locator("[data-hydrating]")).toHaveCount(0, { timeout: SERVER_MS });
}

/**
 * [P4-C close] design MEDIUM 3: at 1440 the related cards sit side by side (the two label lists, the two phrase lists)
 * and the banner texts take both columns; at 320 one column in the same order.
 */
async function cardColumns(page: Page, width: number): Promise<void> {
  const box = async (id: string) => {
    const b = await page.getByTestId(id).first().boundingBox();
    expect(b, id).not.toBeNull();
    return b ?? { x: 0, y: 0, width: 0, height: 0 };
  };
  const [cats, chips, kw, ex, banner] = await Promise.all(
    [
      "content-categories",
      "content-chips",
      "content-keywords",
      "content-exceptions",
      "content-banner-texts",
    ].map(box),
  );
  if (width >= 1280) {
    expect(Math.abs(chips!.y - cats!.y)).toBeLessThanOrEqual(1);
    expect(chips!.x).toBeGreaterThanOrEqual(cats!.x + cats!.width);
    expect(Math.abs(ex!.y - kw!.y)).toBeLessThanOrEqual(1);
    expect(ex!.x).toBeGreaterThanOrEqual(kw!.x + kw!.width);
    expect(banner!.width).toBeGreaterThan(cats!.width + chips!.width);
  } else {
    expect(chips!.y).toBeGreaterThanOrEqual(cats!.y + cats!.height);
    expect(kw!.y).toBeGreaterThanOrEqual(chips!.y + chips!.height);
    expect(Math.abs(chips!.x - cats!.x)).toBeLessThanOrEqual(1);
  }
}

async function shootSizes(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  who: string,
): Promise<void> {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await openContent(page);
    await expect(page.getByTestId("content-game")).toBeVisible();
    await noHorizontalScroll(page);
    await cardColumns(page, width);
    await shoot(`content-${who}-${String(width)}`, { fullPage: true });
  }
}

test("[P4-09] the owner adds a review chip and a customer's review sheet offers it", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(150_000);
  const tag = projectTag();
  await post(page.request, "content-chips-drop", { tag });
  await signInAs("admin_owner");
  const label = `Test chip ${tag} ${letters(4)}`;
  const card = page.getByTestId("content-chips");
  const rsc = trackRsc(page);

  // Another project may save the list between our page load and our save: then the card says "Changed elsewhere"
  // and we add the chip again on a fresh page (KI-211).
  let saved = false;
  for (let attempt = 0; attempt < 5 && !saved; attempt++) {
    await openContent(page);
    await card.getByTestId("content-chips-add").click();
    await card.getByTestId("content-chips-label").last().fill(label);
    const mark = rsc.mark();
    await card.getByTestId("content-chips-save").click();
    const ok = page.getByText("Review chips saved.").first();
    const conflict = card.getByTestId("content-chips-conflict");
    await expect(ok.or(conflict)).toBeVisible({ timeout: SERVER_MS });
    saved = await ok.isVisible();
    // KI-52: a saved card refreshes the page; let that refresh finish before the next goto (WebKit cancels it noisily).
    if (saved) await rsc.refreshed(mark);
  }
  expect(saved, "saved within five tries").toBe(true);
  await openContent(page);
  await expect(card.getByTestId("content-chips-label").last()).toHaveValue(label);
  await expect(card.getByTestId("content-chips-same")).toHaveText("Same chips for every rating.");

  const member = await newClientContext(browser, baseURL ?? "");
  try {
    const me = (await post(member.request, "session", { role: "customer", profile: true })) as {
      userId: string;
    };
    const shop = (await post(member.request, "shop", {
      status: "active",
      name: `Chip Café ${letters(6)}`,
      details: true,
      programme: "sample",
      memberUserId: me.userId,
      visits: 1,
    })) as { shopId: string; shopCode: string };
    const customer = await member.newPage();
    await customer.goto(`/s/${shop.shopCode}`);
    await customer.getByTestId("landing-rate").click();
    const sheet = customer.getByRole("dialog", { name: /^How was / });
    await expect(sheet).toBeVisible({ timeout: SERVER_MS });
    const ask = customer.getByRole("dialog", { name: /^What could / });
    await sheet.getByRole("radio", { name: "5 stars" }).click();
    await sheet.getByTestId("review-submit").click();
    await expect(ask.getByRole("button", { name: label })).toBeVisible();
    // The same chips for every rating (COMPLIANCE §1, P3-01): the edited list offers the new chip at 1 star too.
    await customer.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    await sheet.getByRole("radio", { name: "1 star" }).click();
    await sheet.getByTestId("review-submit").click();
    await expect(ask.getByRole("button", { name: label })).toBeVisible();
  } finally {
    await member.close();
  }

  await shootSizes(page, shoot, "owner");
  // Leave the run's list as we found it: this project's chip dropped (retired chips would pile up otherwise).
  await post(page.request, "content-chips-drop", { tag });
});

test("[P4-09] a moderator edits the content cards and sees Stack the Gold read-only", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  await signInAs("admin_moderator");
  await openContent(page);
  for (const id of [
    "content-categories",
    "content-keywords",
    "content-exceptions",
    "content-chips",
    "content-banner-texts",
  ]) {
    await expect(page.getByTestId(`${id}-save`)).toBeEnabled();
  }
  await expect(page.getByTestId("content-keywords-count")).toHaveText(/^[\d,]+ of 2,000$/);
  await expect(page.getByTestId("content-banner-texts-thumb")).toHaveCount(6);
  const game = page.getByTestId("content-game");
  await expect(game.getByTestId("content-game-read-only")).toHaveText(
    "Only an admin owner can change these.",
  );
  await expect(game.getByRole("textbox")).toHaveCount(0);
  await expect(game.getByTestId("content-game-save")).toHaveCount(0);
  // W7: the reviewers' sign-in is read-only too; its states: src/features/admin/content/review-access-card.test.tsx.
  const reviewers = page.getByRole("region", { name: "Google Play reviewers" });
  // One switch for the whole run: review-account.spec.ts turns it on for a while (KI-211), so both states are right here.
  await expect(reviewers.getByTestId("review-access-state")).toHaveText(/^(Off|Open until .+)$/);
  await expect(reviewers.getByTestId("review-access-read-only")).toBeVisible();
  await expect(reviewers.getByRole("switch")).toHaveCount(0);
  await shootSizes(page, shoot, "moderator");
});

test("[P4-09] P4-C close QA (WCAG 2.4.11): at 320 the keyboard reaches the label fields clear of the dock", async ({
  page,
  signInAs,
}) => {
  test.skip(
    test.info().project.name !== "chromium",
    "keyboard focus scrolling; one desktop browser",
  );
  test.setTimeout(90_000);
  await signInAs("admin_moderator");
  await page.setViewportSize({ width: 320, height: 844 });
  await openContent(page);
  await expectTabFocusClearOfDock(page.getByTestId("content-categories-label").first());
  await expectTabFocusClearOfDock(page.getByTestId("content-chips-label").first(), 200);
});

test("[P5-14] an owner switches the Market off and on from the page, and a moderator only reads it", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.skip(
    test.info().project.name !== "desktop1440",
    "one stored switch for the whole run: one project changes it",
  );
  test.setTimeout(120_000);
  const row = page.getByTestId("platform-switch-marketplace");
  const market = row.getByRole("switch", { name: "Market" });
  const state = page.getByTestId("platform-switch-state-marketplace");
  const change = async (to: "on" | "off"): Promise<void> => {
    await market.click();
    const dialog = page.getByRole("dialog", { name: `Turn the Market ${to}?` });
    await expect(dialog).toBeVisible();
    if (to === "off") {
      await expect(dialog).toContainText("Appeals stay open");
      await expect(state).toHaveText("on"); // nothing is sent before the yes
      await shoot("platform-switches-confirm-off", { fullPage: false });
    }
    await dialog.getByTestId("platform-switch-marketplace-confirm").click();
    await expect(page.getByText(`The Market is ${to}.`).first()).toBeVisible({
      timeout: SERVER_MS,
    });
    await expect(dialog).toBeHidden();
    await openContent(page);
    await expect(state).toHaveText(to);
    await expect(market).toHaveAttribute("aria-checked", String(to === "on"));
  };

  await signInAs("admin_owner");
  // The run's environment keeps the Market on for every other spec, so for this page it is locked and says why.
  await openContent(page);
  await expect(state).toHaveText("on");
  await expect(market).toBeDisabled();
  await expect(row).toContainText("FLAG_MARKETPLACE=true");

  // From here this browser reads the stored switch (src/server/services/flags-request.ts); nobody else's Market moves.
  await page.setExtraHTTPHeaders({ ...testApiHeaders(), "x-test-flags-stored": "marketplace" });
  await openContent(page);
  if ((await state.textContent()) === "off") await change("on");
  await change("off");
  await change("on");

  // W7: this server holds a review code (server-env.ts), so an owner gets a working switch. review-account.spec.ts turns
  // it on for a while, so both states are right; off and locked without a code: review-access-card.test.tsx.
  const reviewers = page.getByTestId("review-access-card");
  await expect(reviewers.getByRole("switch", { name: "Reviewers can sign in" })).toBeEnabled();
  await expect(reviewers.getByTestId("review-access-state")).toHaveText(/^(Off|Open until .+)$/);

  const card = page.getByTestId("platform-switches");
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await openContent(page);
    await noHorizontalScroll(page);
    await card.scrollIntoViewIfNeeded();
    await shoot(`platform-switches-${String(width)}`, { fullPage: true });
  }

  await signInAs("admin_moderator");
  await openContent(page);
  await expect(card.getByTestId("platform-switches-read-only")).toBeVisible();
  await expect(card.getByRole("switch")).toHaveCount(0);
  await expect(state).toHaveText("on");
  await shoot("platform-switches-moderator", { fullPage: true });
});
