import { expect, newClientContext, test, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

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

/** Stands in for a larger text size: every text doubles, boxes don't. A real phone's own text setting isn't checked here. */
async function doubleText(page: Page): Promise<void> {
  await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>("body *")];
    const sizes = all.map((e) => parseFloat(getComputedStyle(e).fontSize));
    all.forEach((e, i) => {
      e.style.setProperty("font-size", `${String((sizes[i] ?? 16) * 2)}px`, "important");
    });
  });
}

for (const { route, name, shot } of [
  { route: "/sign-in", name: "Email me a sign-in link", shot: "customer-sign-in" },
  { route: "/join", name: "Submit application", shot: "join" },
]) {
  test(`[P5-14] ${route}: text at twice its size: the button's words stay inside the button`, async ({
    page,
    shoot,
  }) => {
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(route);
      const send = page.getByRole("button", { name });
      await expect(send).toBeEnabled();
      await doubleText(page);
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
      await shoot(`${shot}-text-200-${String(width)}`, { fullPage: true });
    }
  });
}

/** The fields whose label leaves the field or, once floated, runs into the value's line (empty = all fine). */
async function misplacedLabels(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const bad: string[] = [];
    for (const field of document.querySelectorAll<HTMLElement>(".m-field")) {
      const input = field.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
      const label = field.querySelector("label");
      if (!input || !label || field.offsetParent === null) continue;
      await Promise.all(label.getAnimations().map((a) => a.finished.catch(() => undefined)));
      const box = input.getBoundingClientRect();
      const text = label.getBoundingClientRect();
      const css = getComputedStyle(input);
      const [size, above, below] = [css.fontSize, css.paddingTop, css.paddingBottom].map(
        parseFloat,
      );
      // The value's line (line-height 1) sits in the middle of what the padding leaves.
      const valueTop = (box.top + above! + box.bottom - below! - size!) / 2;
      const floated = getComputedStyle(label).transform !== "none";
      const limit = floated ? valueTop + 1 : box.bottom;
      if (text.top < box.top || text.bottom > limit || valueTop + size! > box.bottom) {
        bad.push(
          `${label.textContent}: ${String(text.top - box.top)} to ${String(text.bottom - box.top)}, limit ${String(limit - box.top)}`,
        );
      }
    }
    return bad;
  });
}

/** The labels that end in "…" because they don't fit. */
const cutLabels = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".m-field label")]
      .filter((l) => l.offsetParent !== null && l.scrollWidth > l.clientWidth)
      .map((l) => l.textContent),
  );

test("[P5-14] /join: text at twice its size, 320 px: the two address lines can be told apart", async ({
  page,
  shoot,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/join");
  const lines = [page.getByLabel("Address line 1"), page.getByLabel("Address line 2")];
  for (const line of lines) await expect(line).toBeEnabled();
  await doubleText(page);
  expect(await cutLabels(page), "empty").not.toContainEqual(expect.stringMatching(/^Address line/));
  await shoot("join-address-text-200-320");
  for (const line of lines) await line.fill("12 Camden High Street");
  expect(await cutLabels(page), "filled in").not.toContainEqual(
    expect.stringMatching(/^Address line/),
  );
  await lines[1]?.scrollIntoViewIfNeeded();
  await shoot("join-address-text-200-filled-320");
});

for (const route of ["/sign-in", "/staff/sign-in", "/join"]) {
  test(`[P5-14] ${route}: text at twice its size keeps every label inside its field, empty and filled in`, async ({
    page,
    shoot,
  }) => {
    const name = route.slice(1).replace("/", "-");
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(route);
    const fields = page.locator(".m-field input:enabled");
    await expect(fields.first()).toBeEnabled();
    // At the normal size the field is the reference's: 58 px, its label 19 px down.
    await expect(fields.first()).toHaveCSS("height", "58px");
    await expect(page.locator(".m-field label").first()).toHaveCSS("top", "19px");
    expect(await misplacedLabels(page), "normal size").toEqual([]);
    await shoot(`${name}-fields-320`, { fullPage: true });

    await doubleText(page);
    expect(await misplacedLabels(page), "200%, empty").toEqual([]);
    // Nothing is wider than the screen: the page doesn't scroll sideways.
    const wide = await page.evaluate(() => {
      const limit = document.documentElement.clientWidth;
      return document.documentElement.scrollWidth <= limit
        ? []
        : [...document.querySelectorAll("main *, header *")]
            .filter((e) => e.getBoundingClientRect().right > limit + 1)
            .map(
              (e) =>
                `${e.tagName} ${String(Math.round(e.getBoundingClientRect().right))} ${e.textContent.slice(0, 40)}`,
            );
    });
    expect(wide, "200%: past the screen's edge").toEqual([]);
    await shoot(`${name}-fields-text-200-320`, { fullPage: true });

    for (const field of await fields.all()) {
      const type = await field.getAttribute("type");
      await field.fill(type === "email" ? "sam@example.com" : type === "url" ? "" : "Sample");
    }
    expect(await misplacedLabels(page), "200%, filled in").toEqual([]);
    await shoot(`${name}-fields-text-200-filled-320`, { fullPage: true });
  });
}
