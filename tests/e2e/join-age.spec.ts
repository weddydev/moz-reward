import { demoModeOn } from "./support/demo-mode";
import { axeProblems, expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * IC-4 step B (production build): the join sheet's terms box and its 18+ question at a shop abroad. The adult's join
 * abroad is foreign-numbers.spec.ts; what the server stores or refuses is tests/integration/join-countries.test.ts.
 */
const SA_SHOP = "Riyadh Roasters";
const LONDON_YEAR = Number(
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric" }).format(),
);

async function seedShop(
  page: Page,
  body: { name: string; country?: "SA"; memberUserId?: string },
): Promise<{ shopId: string; shopCode: string }> {
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", ...body },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

test("[IC-4] under 18 at a shop abroad: refused, only the sign-in is kept, and the account can be deleted", async ({
  page,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(60_000);
  await signInAs("customer", { profile: false });
  const { shopCode } = await seedShop(page, { name: SA_SHOP, country: "SA" });
  await demoModeOn(page);
  await page.goto(`/s/${shopCode}?join=1`);
  const sheet = page.getByRole("dialog", { name: `Join ${SA_SHOP}` });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("join-terms")).not.toBeChecked();
  await expect(sheet.getByTestId("age-month")).toHaveValue("");
  await expect(sheet.getByTestId("age-kept")).toContainText(
    "If you're under 18 we don't keep your details or your answer, only your sign-in account.",
  );

  await sheet.getByLabel("Full name").fill("Omar Khan");
  await sheet.getByLabel("Mobile number", { exact: true }).fill("050 123 4567");
  await sheet.getByTestId("age-month").selectOption("1");
  await sheet.getByTestId("age-year").selectOption(String(LONDON_YEAR - 16));
  await sheet.getByTestId("join-terms").check();
  await sheet.getByTestId("join-submit").click();
  await expect(sheet.getByTestId("age-double-check")).toBeVisible();
  expect(await axeProblems(page, baseURL), "the form with its double-check").toEqual([]);
  await shoot("join-sheet-abroad", { fullPage: false });
  await sheet.getByTestId("join-submit").click();

  const refused = sheet.getByTestId("join-age-refused");
  await expect(refused).toContainText("Shops in Saudi Arabia are for people aged 18 or over.");
  await expect(refused).toContainText("Only your sign-in account is left, and you can delete it.");
  await expect(sheet.getByTestId("join-form")).toHaveCount(0);
  expect(await axeProblems(page, baseURL), "the refusal").toEqual([]);
  await shoot("join-sheet-refused", { fullPage: false });

  // Nothing typed was kept: a new visit asks for everything again, as for any new account.
  await page.reload();
  await page.getByTestId("landing-collect").click();
  await expect(sheet.getByLabel("Full name")).toHaveValue("");
  await sheet.getByTestId("join-submit").click();
  await expect(sheet.getByTestId("age-error")).toBeVisible();

  // The account without a profile can be deleted, from the refusal's own link.
  await sheet.getByLabel("Full name").fill("Omar Khan");
  await sheet.getByLabel("Mobile number", { exact: true }).fill("050 123 4567");
  await sheet.getByTestId("age-month").selectOption("1");
  await sheet.getByTestId("age-year").selectOption(String(LONDON_YEAR - 16));
  await sheet.getByTestId("join-terms").check();
  await sheet.getByTestId("join-submit").click();
  await expect(sheet.getByTestId("age-double-check")).toBeVisible();
  await sheet.getByTestId("join-submit").click();
  const link = refused.getByRole("link", { name: "Delete your account" });
  await expect(link).toHaveAttribute("href", "/delete-account");
  await link.click();
  await expect(page).toHaveURL(/\/me\/privacy\/delete$/);
  await page.getByRole("checkbox", { name: /I understand that my account/ }).check();
  await page.getByTestId("delete-confirm").click();
  await expect(page).toHaveURL(/\/delete-account\/done$/);
  const session = await page.request.get("/api/auth/get-session");
  expect(await session.json()).toBeNull();
});

test("[IC-4] a member's repeat scan abroad asks nothing", async ({ page, signInAs }) => {
  const me = await signInAs("customer");
  const { shopId, shopCode } = await seedShop(page, {
    name: SA_SHOP,
    country: "SA",
    memberUserId: me.userId,
  });
  await demoModeOn(page);
  await page.goto(`/s/${shopCode}?src=qr`);
  await expect(page.getByText("You’re a member")).toBeVisible();
  await expect(page.getByTestId("landing-collect")).toHaveAttribute("href", `/shops/${shopId}`);
  await page.goto(`/s/${shopCode}?join=1`);
  await expect(page).toHaveURL(`/shops/${shopId}`);
  await expect(page.getByTestId("member-card")).toBeVisible();
  await expect(page.getByTestId("join-terms")).toHaveCount(0);
  await expect(page.getByTestId("age-month")).toHaveCount(0);
});

test("[IC-4] a UK join asks one thing more than before: the terms box", async ({
  page,
  baseURL,
  signInAs,
  shoot,
}) => {
  await signInAs("customer", { profile: false });
  const name = "Corner Grocer";
  const { shopId, shopCode } = await seedShop(page, { name });
  await page.goto(`/s/${shopCode}?join=1`);
  const sheet = page.getByRole("dialog", { name: `Join ${name}` });
  await expect(sheet).toBeVisible();
  // 13+, terms and marketing: no birth year for a UK shop and a UK number.
  await expect(sheet.getByRole("checkbox")).toHaveCount(3);
  await expect(sheet.getByTestId("age-month")).toHaveCount(0);
  await expect(sheet.getByRole("link", { name: "Terms of Use" })).toHaveAttribute("href", "/terms");
  await expect(sheet.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
    "href",
    "/privacy",
  );

  await sheet.getByLabel("Full name").fill("Tom Reid");
  await sheet.getByLabel("UK mobile number").fill("07400 654321");
  await sheet.getByRole("checkbox", { name: "I am 13 or over" }).check();
  await sheet.getByTestId("join-submit").click();
  await expect(sheet.getByText("Please agree to the Terms of Use to join.")).toBeVisible();
  await expect(sheet.getByTestId("join-terms")).toBeFocused();
  expect(await axeProblems(page, baseURL), "the form with the terms asked for").toEqual([]);
  await shoot("join-sheet-uk", { fullPage: false });
  await sheet.getByTestId("join-terms").check();
  await sheet.getByTestId("join-submit").click();
  await expect(page).toHaveURL(`/shops/${shopId}?welcome=1`);
});
