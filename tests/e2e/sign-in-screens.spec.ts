import { expect, newClientContext, test, uniqueEmail } from "./support/test";

// P0-06 "Verify": screenshots of the sign-in screens on every project (mobile + desktop), plus 320 px.

test("[P0-06] customer sign-in names the shop when coming from its page; screenshots", async ({
  page,
  signInAs,
  browser,
  baseURL,
  shoot,
}) => {
  // An owner's shop is active; read its code, then visit sign-in as a signed-out visitor.
  const owner = await signInAs("owner");
  expect(owner.shopCode).toMatch(/^[2-9A-HJKMNP-TV-Z]{6}$/);
  const visitor = await newClientContext(browser, baseURL!);
  const p = await visitor.newPage();

  await p.goto(`/sign-in?returnTo=%2Fs%2F${owner.shopCode}`);
  await expect(p.getByTestId("shop-context")).toHaveText(
    "Sign in to collect gold at Brew & Bloom Café.",
  );
  await p.goto("/sign-in?returnTo=%2Fs%2FZZZZZZ"); // unknown shop: no context, no hint it exists
  await expect(p.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expect(p.getByTestId("shop-context")).toHaveCount(0);
  await visitor.close();

  await page.context().clearCookies();
  await page.goto(`/sign-in?returnTo=%2Fs%2F${owner.shopCode}`);
  await expect(page.getByTestId("shop-context")).toBeVisible();
  await shoot("customer-sign-in-shop");
  await page.setViewportSize({ width: 320, height: 720 });
  await shoot("customer-sign-in-shop-320");
});

test("[P0-06] customer sign-in, check-your-email and expired-link screens", async ({
  page,
  shoot,
}) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await shoot("customer-sign-in");

  await page.getByLabel("Email").fill(uniqueEmail("e2e-screens"));
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  await shoot("customer-check-email");

  await page.goto("/sign-in/link-expired");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await shoot("customer-link-expired");
});

test("[P0-06] staff sign-in and TOTP enrolment screens", async ({ page, createUser, shoot }) => {
  const user = await createUser("e2e-screens-staff");
  await page.goto("/staff/sign-in");
  await expect(page.getByLabel("Password")).toBeVisible();
  await shoot("staff-sign-in");

  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/staff\/security/);
  // P2-04 (C-07): the enrolment itself lives on the invite page now (staff.spec.ts shoots it).
  await expect(page.getByTestId("enrol-needs-invite")).toBeVisible();
  await shoot("staff-totp-needs-invite");
});

test("[P5-14] text at twice its size: the sign-in button's words stay inside the button", async ({
  page,
  shoot,
}) => {
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/sign-in");
    const send = page.getByRole("button", { name: "Email me a sign-in link" });
    await expect(send).toBeEnabled();
    // What a browser's text size setting does (Safari's "aA", Android's font size): every text doubles, boxes don't.
    await page.evaluate(() => {
      const all = [...document.querySelectorAll<HTMLElement>("body *")];
      const sizes = all.map((e) => parseFloat(getComputedStyle(e).fontSize));
      all.forEach((e, i) => {
        e.style.setProperty("font-size", `${String((sizes[i] ?? 16) * 2)}px`, "important");
      });
    });
    await expect(send).toHaveCSS("font-size", "32px");
    const over = await send.evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button);
      const text = range.getBoundingClientRect(); // the letters' own height, tails included, not the line's
      const box = button.getBoundingClientRect();
      return Math.max(
        box.top - text.top,
        text.bottom - box.bottom,
        box.left - text.left,
        text.right - box.right,
      );
    });
    expect(over, `${String(width)} px: words past the button's edge, px`).toBeLessThanOrEqual(0);
    await shoot(`customer-sign-in-text-200-${String(width)}`, { fullPage: true });
  }
});
