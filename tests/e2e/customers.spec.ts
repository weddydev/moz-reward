import { readFileSync } from "node:fs";
import { type APIRequestContext, type Page } from "@playwright/test";
import { TOTP } from "otpauth";
import { expect, test, testApiHeaders } from "./support/test";

// P2-03 on the production build: the team's Customers page lists only this shop's members; search by name,
// member ID or the whole phone number (sent in the POST body, never the URL); a member's profile with stats,
// history and the team's note; the phone stays hidden until a reveal (owner yes, staff without permission no).
// The owner exports the list as CSV after a TOTP check: a job prepares it, the download is a one-time form POST.
// Screenshots at 1440, 390 and 320 (.artifacts/screens/P2-03).

const NAME = "Aisha Khan"; // makeCustomerProfile's default name
const PHONE = "+447400123456"; // a valid UK mobile (07700 900xxx is the drama range and fails validation)
/** The step-up's refusal (src/server/auth/step-up.ts WRONG_CODE_MESSAGE; server-only, so not imported). */
const WRONG_CODE_MESSAGE =
  "That code didn't work. Please check your authenticator app and try again.";

/** A customer (own cookie jar) who is a member of a new active shop with the sample programme and 2 visits. */
async function seedShop(request: APIRequestContext): Promise<{ shopId: string }> {
  const s = await request.post("/api/test/session", {
    data: { role: "customer" },
    headers: testApiHeaders(),
  });
  expect(s.status(), "customer session").toBe(200);
  const { userId } = (await s.json()) as { userId: string };
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Brew & Bloom Café",
      programme: "sample",
      memberUserId: userId,
      member: { phone: PHONE },
      visits: 2,
    },
    headers: testApiHeaders(),
  });
  expect(res.ok(), "seed shop").toBe(true);
  return (await res.json()) as { shopId: string };
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function searchFor(page: Page, text: string): Promise<void> {
  await page.getByTestId("customers-search").fill(text);
  await page.getByRole("button", { name: "Search" }).click();
}

test("[P2-03] search → profile → reveal: only this shop's member, phone hidden until a logged reveal; the team's note", async ({
  page,
  request,
  signInAs,
  shoot,
  browserName,
}) => {
  const chromium = browserName === "chromium";
  test.setTimeout(120_000);
  const { shopId } = await seedShop(request);
  // Another shop's member must never show here.
  await seedShop(request);
  await signInAs("owner", { shopId });
  await page.setViewportSize({ width: 1440, height: 900 });
  const searches: string[] = [];
  page.on("request", (r) => {
    searches.push(r.url());
  });
  await page.goto("/dashboard/customers");

  const rows = page.getByTestId("customer-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByTestId("customer-name")).toHaveText(NAME);
  await expect(rows.first().getByTestId("customer-member-id")).toHaveText(
    /^[0-9A-Z]{3}-[0-9A-Z]{3}$/,
  );
  await expect(rows.first()).toContainText("Hidden");
  await expect(page.getByTestId("customers-caption")).toHaveText("All members: 1");
  // Breakpoint shots and layouts on Chromium; Linux WebKit can hold back the resize's matchMedia change (KI-104),
  // and its phone layout runs on the iphone14 project.
  for (const width of chromium ? [1440, 390, 320] : []) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await expect(
      page.locator(
        width >= 1024 ? "div[data-testid=customers-list]" : "ul[data-testid=customers-list]",
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(rows).toHaveCount(1);
    await noHorizontalScroll(page);
    await shoot(`customers-list-${String(width)}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // Too short: nothing is searched, the field asks for more.
  await searchFor(page, "Ai");
  await expect(page.getByText("Type 3 or more letters or numbers")).toBeVisible();
  // The whole phone number finds the member through the blind index; it never goes into a URL.
  await searchFor(page, "07400 123456");
  await expect(page.getByTestId("customers-caption")).toHaveText("Results for “07400 123456”");
  await expect(rows).toHaveCount(1);
  expect(searches.filter((u) => u.includes("123456"))).toEqual([]);
  expect(page.url()).not.toContain("123456");
  // A wildcard is text, not a pattern: as one, "a%i" would match "Aisha".
  await searchFor(page, "a%i");
  await expect(page.getByTestId("customers-empty")).toContainText("No members found");
  // Nothing for the index to look up (no letter or digit): too short, never a platform-wide probe (A1 review M1).
  await searchFor(page, "%%%");
  await expect(page.getByText("Type 3 or more letters or numbers")).toBeVisible();
  // Nothing was searched, so there is nothing to clear: the unsearched list stays, as for "Ai" above.
  await expect(page.getByTestId("customers-search-clear")).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await searchFor(page, "aisha");
  await expect(rows).toHaveCount(1);
  // P4-10 (FOLLOWUPS L131): accents, case and full width fold away; the definer folds, then escapes.
  for (const folded of ["ÁISHA", "ａｉｓｈａ"]) {
    await searchFor(page, folded);
    await expect(page.getByTestId("customers-caption")).toHaveText(`Results for “${folded}”`);
    await expect(rows).toHaveCount(1);
  }
  await searchFor(page, "ａ％ｉ");
  await expect(page.getByTestId("customers-empty")).toContainText("No members found");
  await page.getByTestId("customers-search-clear").click();
  await expect(rows).toHaveCount(1);

  await page.getByRole("button", { name: `Open ${NAME}` }).click();
  await expect(page).toHaveURL(/\/dashboard\/customers\/[0-9a-f-]{36}$/);
  const profile = page.getByTestId("customer-profile");
  await expect(profile.getByTestId("customer-profile-name")).toHaveText(NAME);
  await expect(profile).toHaveAttribute("data-status", "active");
  await expect(page.getByTestId("customer-history-row")).toHaveCount(2);
  // P3-06: only for those who manage offers.
  await expect(page.getByTestId("private-offer-open")).toBeVisible();
  await expect(page.getByTestId("customer-phone-hidden")).toBeVisible();
  await expect(page.getByTestId("customer-phone")).toHaveCount(0);

  await page.getByTestId("customer-phone-reveal").click();
  await expect(page.getByTestId("customer-phone")).toHaveText("+44 7400 123456");

  const note = page.getByTestId("customer-note");
  await note.fill("Loves oat lattes. =1+1 stays text.");
  await expect(page.getByTestId("customer-note-count")).toHaveText("34 / 300");
  await page.getByTestId("customer-note-save").click();
  await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Note saved.");

  // Leaving or reloading hides the number again; the note stays.
  await page.reload();
  await expect(page.getByTestId("customer-phone-hidden")).toBeVisible();
  await expect(page.getByTestId("customer-note")).toHaveValue("Loves oat lattes. =1+1 stays text.");
  // Breakpoint shots and layouts on Chromium; Linux WebKit can hold back the resize's matchMedia change (KI-104),
  // and its phone layout runs on the iphone14 project.
  for (const width of chromium ? [1440, 390, 320] : []) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await expect(
      page.locator(
        width >= 1024 ? "div[data-testid=customer-history]" : "ul[data-testid=customer-history]",
      ),
    ).toBeVisible({ timeout: 15_000 });
    await noHorizontalScroll(page);
    await shoot(`customer-profile-${String(width)}`);
  }

  await page.getByTestId("customer-back").click();
  await expect(page).toHaveURL(/\/dashboard\/customers$/);
});

test("[P2-03] staff see members but can't reveal a phone without the owner's permission, and can't export", async ({
  page,
  request,
  signInAs,
}) => {
  // Linux WebKit can draw no frame for seconds after a load (KI-10); the click's "stable" check waits for frames.
  test.setTimeout(60_000);
  const { shopId } = await seedShop(request);
  await signInAs("staff", { shopId });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/dashboard/customers");
  await expect(page.getByTestId("customer-row")).toHaveCount(1);
  await expect(page.getByTestId("customers-export")).toHaveCount(0);
  await page.getByRole("button", { name: `Open ${NAME}` }).click();
  await page.getByTestId("customer-phone-reveal").click();
  await expect(page.getByTestId("customer-phone-error")).toHaveText(
    "Only the owner, or staff they allow, can see phone numbers.",
  );
  await expect(page.getByTestId("customer-phone")).toHaveCount(0);
});

test.describe("export", () => {
  // WebKit reports the form POST that turns into a download as a failed request ("Frame load interrupted"),
  // its name for what Chromium calls ERR_ABORTED (which the guard already ignores). Since the response carries the
  // sandboxed file CSP (P2-05, KI-121) WebKit words it "Provisional navigation canceled" (KI-124); the download
  // still completes (asserted below). Only that request, only here.
  test.use({
    guardAllow: [
      /^requestfailed: POST \S+\/api\/customers\/export (Frame load interrupted|Provisional navigation canceled\.)$/,
    ],
  });

  test("[P2-03] the owner exports after a TOTP check: a wrong code creates nothing; the CSV has only the COMPLIANCE §2 columns", async ({
    page,
    request,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    const { shopId } = await seedShop(request);
    const owner = await signInAs("owner", { shopId, totp: true });
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard/customers");

    await page.getByTestId("customers-export").click();
    const dialog = page.getByTestId("export-dialog");
    await expect(dialog).toHaveAttribute("data-step", "code");
    // A wrong code: no export is created.
    const wrong = totp.generate() === "000000" ? "111111" : "000000";
    await page.getByTestId("export-code").fill(wrong);
    await page.getByTestId("export-confirm").click();
    await expect(dialog).toContainText(WRONG_CODE_MESSAGE);
    await expect(dialog).toHaveAttribute("data-step", "code");
    const none = await request.post("/api/test/customer-exports", {
      data: { shopId },
      headers: testApiHeaders(),
    });
    expect(((await none.json()) as { written: number }).written).toBe(0);

    await page.getByTestId("export-code").fill(totp.generate());
    await shoot("customers-export-code-1440", { fullPage: false });
    await page.getByTestId("export-confirm").click();
    await expect(dialog).toHaveAttribute("data-step", "preparing");
    // The worker's job (no worker runs in E2E).
    const ran = await request.post("/api/test/customer-exports", {
      data: { shopId },
      headers: testApiHeaders(),
    });
    expect(((await ran.json()) as { written: number }).written).toBe(1);
    await expect(dialog).toHaveAttribute("data-step", "ready", { timeout: 15_000 });
    await expect(page.getByTestId("export-status")).toContainText("(1 member)");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("export-download").click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.csv$/);
    // The browser may run in the Linux container (pnpm e2e:linux): save a local copy rather than read its path.
    const file = test.info().outputPath("customers.csv");
    await download.saveAs(file);
    const csv = readFileSync(file, "utf8");
    const lines = csv.replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toBe("Name,Joined,Visits,Last visit,Total spend (£),Birthday");
    expect(lines[1]).toMatch(/^Aisha Khan,/);
    expect(csv).not.toContain("7400");
    expect(csv).not.toMatch(/[0-9A-Z]{6}/); // no member ID
    expect(page.url()).not.toContain("token");
  });
  test("[P4-10] at the daily limit the dialog says so before asking for the code (FOLLOWUPS L129)", async ({
    page,
    request,
    signInAs,
    shoot,
  }) => {
    const { shopId } = await seedShop(request);
    await signInAs("owner", { shopId, totp: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard/customers");
    await page.getByTestId("customers-export").click();
    const dialog = page.getByTestId("export-dialog");
    await expect(dialog).toHaveAttribute("data-step", "code");
    await expect(page.getByTestId("export-left")).toHaveText("5 of 5 exports left today.");
    await page.keyboard.press("Escape");

    const spent = await request.post("/api/test/customer-exports", {
      data: { shopId, usedUp: 5 },
      headers: testApiHeaders(),
    });
    expect(((await spent.json()) as { written: number }).written).toBe(5);
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 900 });
      await page.goto("/dashboard/customers");
      await page.getByTestId("customers-export").click();
      await expect(dialog).toHaveAttribute("data-step", "limit");
      await expect(page.getByTestId("export-status")).toHaveText(
        "You can export the customer list 5 times a day. Please try again tomorrow.",
      );
      await expect(page.getByTestId("export-code")).toHaveCount(0);
      await expect(page.getByTestId("export-confirm")).toHaveCount(0);
      await shoot(`customers-export-limit-${String(width)}`, { fullPage: false });
      await page.keyboard.press("Escape");
    }
  });
});

test("[P4-10] at 320 the Customers board never scrolls sideways, at rest or once a tab's slide has settled", async ({
  page,
  request,
  signInAs,
}) => {
  // P4-10 A2: tab panels clip sideways only while they slide (`.m-panels[data-sliding]`), so a card's lift shadow
  // is whole at rest; nothing in a panel may then widen the page (design review MEDIUM, 13 Dec).
  const { shopId } = await seedShop(request);
  await signInAs("owner", { shopId });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/dashboard/customers");
  const list = page.getByRole("tablist").first();
  await expect(list.getByRole("tab").first()).toBeEnabled({ timeout: 15_000 });
  const panels = page.locator(".m-panels").first();
  await noHorizontalScroll(page);
  const tabs = list.getByRole("tab");
  const n = await tabs.count();
  expect(n).toBeGreaterThan(1);
  for (const i of [...Array.from({ length: n }, (_, k) => k).slice(1), 0]) {
    await tabs.nth(i).click();
    await expect(tabs.nth(i)).toHaveAttribute("aria-selected", "true");
    await expect(panels).not.toHaveAttribute("data-sliding", /.*/, { timeout: 5_000 });
    // WebKit keeps a finished slide's last transform in its styles until the next frame (measured: 26 px, with the
    // animation already `finished`), and a busy runner can take a while to draw one (KI-10). What is drawn counts.
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(drawn)));
    await noHorizontalScroll(page);
  }
});
