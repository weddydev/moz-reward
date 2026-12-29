import { demoModeOn } from "./support/demo-mode";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * DI-02 (production build): a customer with a Saudi number joins a Saudi shop, sees the number with its country code in
 * Me, and changes only their name without touching it (security design check, item 1). Demo mode is on for this spec's
 * own requests only (`x-test-flags: demo-mode`, as join-countries.spec.ts); the UK wording and rules with it off are
 * join.spec.ts and me.spec.ts, unchanged. Screenshots of the join sheet and Edit profile at 320, 390 and 1440
 * (.artifacts/screens/untagged).
 */
/** WebKit only at 390 (the iPhone): on Linux each extra load starves its frames for seconds (KI-10). */
const widths = (page: Page): readonly number[] =>
  page.context().browser()?.browserType().name() === "webkit" ? [390] : [320, 390, 1440];
const SHOP = "Riyadh Roasters";
const HOME_HINT = "Include your country code if your number isn't from";

async function saudiShop(
  page: Page,
  member: Record<string, unknown> = {},
): Promise<{ shopId: string; shopCode: string }> {
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", name: SHOP, country: "SA", ...member },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

test("[DI-02] joining a Saudi shop: the country hint, a UK number asked for its code, a Saudi one joins", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.slow(true, "three loads for the shots at 320/390/1440, then the join");
  await signInAs("customer", { profile: false });
  const { shopId, shopCode } = await saudiShop(page);
  await demoModeOn(page);

  const sheet = page.getByRole("dialog", { name: `Join ${SHOP}` });
  const phone = sheet.getByLabel("Mobile number", { exact: true });
  // The size is set before each load: WebKit keeps an open sheet's height through a later resize (join.spec.ts).
  for (const width of widths(page)) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/s/${shopCode}?join=1`);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(`${HOME_HINT} Saudi Arabia.`)).toBeVisible();
    await shoot(`join-sheet-sa-${String(width)}`, { fullPage: false });
  }

  await sheet.getByLabel("Full name").fill("Aisha Khan");
  // IC-4: outside the UK the birth month and year take the place of the 13+ box, with one double-check before sending.
  await expect(sheet.getByRole("checkbox", { name: "I am 13 or over" })).toHaveCount(0);
  await sheet.getByTestId("age-month").selectOption("3");
  await sheet.getByTestId("age-year").selectOption("1990");
  await sheet.getByTestId("join-terms").check();
  const submit = async (): Promise<void> => {
    await sheet.getByTestId("join-submit").click();
    await expect(sheet.getByTestId("age-double-check")).toHaveText("March 1990, is that right?");
    await sheet.getByTestId("join-submit").click();
  };
  // A UK visitor's number without its code: asked for the code, the number kept in the field.
  await phone.fill("07400 123456");
  await submit();
  await expect(
    sheet.getByText(/^Include your country code \(\+44, \+966, \+91 or \+92\)/),
  ).toBeVisible();
  await expect(phone).toBeFocused();
  await expect(phone).toHaveValue("07400 123456");
  await shoot("join-sheet-sa-code-needed", { fullPage: false });

  await phone.fill("050 123 4567");
  await submit();
  await expect(page).toHaveURL(`/shops/${shopId}?welcome=1`);
});

test("[DI-02] Edit profile shows a Saudi number with its code, and a name-only save keeps it", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.slow(true, "three loads for the shots at 320/390/1440, then the save and a reload");
  const me = await signInAs("customer");
  await saudiShop(page, { memberUserId: me.userId, member: { phone: "+966501234567" } });
  await demoModeOn(page);

  for (const width of widths(page)) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/me/profile");
    await expect(page.getByLabel("Mobile number", { exact: true })).toHaveValue("+966 50 123 4567");
    await expect(page.getByText(`${HOME_HINT} the UK.`)).toBeVisible();
    await shoot(`me-profile-sa-${String(width)}`, { fullPage: true });
  }

  await expect(page.getByTestId("profile-save")).toBeEnabled();
  await page.getByLabel("Full name").fill("Aisha Renamed");
  // The save refreshes the page: a reload before that fetch ends cancels it, which WebKit logs as an error (KI-52).
  const refreshed = page.waitForEvent(
    "requestfinished",
    (r) =>
      r.method() === "GET" &&
      r.url().includes("/me/profile?_rsc=") &&
      r.headers()["next-router-prefetch"] === undefined,
  );
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("profile-status")).toHaveText("Your profile is saved.");
  await refreshed;
  await page.reload();
  await expect(page.getByLabel("Full name")).toHaveValue("Aisha Renamed");
  await expect(page.getByLabel("Mobile number", { exact: true })).toHaveValue("+966 50 123 4567");
});
