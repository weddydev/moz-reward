import { expect, test, testApiHeaders, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-08 (production build), journey 10's first half (TESTING §3): a shop applies on the public `/join` page. The
 * postcode lookup (fixture provider) places the pin; the server answers refusals with every bad field and the form
 * keeps every value; the confirmation mail arrives (`/api/test/application-mail` sends what the worker's
 * `email:application-received` sends: E2E runs no worker); a second application from the same email inside 24
 * hours gets "we already have your application". With postcodes.io down the typed address still goes through.
 * OSM tiles are routed to a local PNG. Screenshots at 320, 390 and 1440 (.artifacts/screens/P2-08).
 */

/** A 1×1 grey PNG stands in for every OSM tile. */
const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN48eQOAAVgAqmDUDTiAAAAAElFTkSuQmCC",
  "base64",
);

async function routeTiles(page: Page): Promise<void> {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: TILE }),
  );
}

async function fillApplication(
  page: Page,
  v: { email: string; phone?: string; postcode?: string; business?: string },
): Promise<void> {
  await page.getByTestId("join-business-name").fill(v.business ?? "Brew & Bloom Café");
  await page.getByTestId("join-category").selectOption("cafe");
  await page.getByTestId("join-owner-name").fill("Aisha Khan");
  await page.getByTestId("join-email").fill(v.email);
  await page.getByTestId("join-phone").fill(v.phone ?? "07911 123456");
  await page.getByTestId("join-address-1").fill("123 Camden High St");
  await page.getByTestId("join-town").fill("London");
  await page.getByTestId("join-postcode").fill(v.postcode ?? "nw17jr");
}

async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
): Promise<void> {
  const before = page.viewportSize();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await shoot(`${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}

test.describe("[P2-08] [J10] public shop registration", () => {
  test("a shop applies: postcode pin, plan, terms → received, then the confirmation mail", async ({
    page,
    mail,
    shoot,
  }) => {
    test.slow(true, "nine full-page shots at 320/390/1440");
    await routeTiles(page);
    await page.goto("/join");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Bring your regulars back");
    await expect(page.getByTestId("join-submit")).toBeEnabled();
    await shootWidths(page, shoot, "join-empty");

    const email = uniqueEmail("join-e2e");
    await fillApplication(page, { email });
    await page.getByTestId("join-postcode-find").click();
    await expect(page.getByTestId("join-postcode")).toHaveValue("NW1 7JR");
    await expect(page.getByTestId("join-pin-map")).toBeVisible();
    await page.getByTestId("join-google-link").fill("https://g.page/BrewBloom");
    await page.getByTestId("join-companies-house").fill("sc123456");
    await page.getByTestId("join-plan-lifetime").click();
    await expect(page.getByRole("radio", { name: /Lifetime/ })).toBeChecked();
    await page.getByTestId("join-terms").check();
    await shootWidths(page, shoot, "join-filled");

    await page.getByTestId("join-submit").click();
    const received = page.getByTestId("join-received");
    await expect(received).toBeVisible();
    await expect(received).toContainText(email);
    await expect(received).toBeFocused();
    // DR-M4: the answer stands alone in the card; the form's heading and intro left with the form.
    await expect(page.getByRole("heading", { name: "Apply to join Moz Rewards" })).toHaveCount(0);
    await expect(page.getByText("Tell us about your business.")).toHaveCount(0);
    await shootWidths(page, shoot, "join-received");

    const sent = await page.request.post("/api/test/application-mail", {
      headers: testApiHeaders(),
      data: { email },
    });
    expect(await sent.json()).toEqual({ sent: true });
    const confirmation = await mail.latestTo(email);
    expect(confirmation.subject).toBe("We've received your Moz Rewards application");
    expect(confirmation.text).toContain("Hi Aisha,");
    expect(confirmation.text).toContain("Lifetime plan");
  });

  test("keyboard: ArrowRight moves the plan and the focus ring follows the card, WebKit included; a tap draws none", async ({
    page,
  }) => {
    // P2-B close QA minor 3: WebKit leaves `:focus-visible` false after an arrow key on a radio, so the card lost
    // its ring there. The cards now also draw it while the last input in the group was a key.
    await routeTiles(page);
    await page.goto("/join");
    await expect(page.getByTestId("join-submit")).toBeEnabled();
    const monthlyCard = page.getByTestId("join-plan-monthly");
    const lifetimeCard = page.getByTestId("join-plan-lifetime");
    await page.getByRole("radio", { name: /Monthly/ }).focus();
    await page.keyboard.press("ArrowRight");
    const lifetime = page.getByRole("radio", { name: /Lifetime/ });
    await expect(lifetime).toBeChecked();
    await expect(lifetime).toBeFocused();
    await expect(lifetimeCard).toHaveCSS("outline-style", "solid");
    await expect(lifetimeCard).toHaveCSS("outline-width", "2px");
    await expect(monthlyCard).toHaveCSS("outline-style", "none");
    await monthlyCard.click();
    await expect(page.getByRole("radio", { name: /Monthly/ })).toBeChecked();
    await expect(monthlyCard).toHaveCSS("outline-style", "none");
  });

  test("[P5-14] the postcode box shows a whole postcode at every desktop width", async ({
    page,
  }) => {
    // The same row as Settings > Location, where a postcode was cut (the S-01 walk): at 1024 px it had 27 px here.
    await routeTiles(page);
    await page.goto("/join");
    const box = page.getByTestId("join-postcode");
    for (const width of [640, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect
        .poll(
          () =>
            box.evaluate((el) => {
              const css = getComputedStyle(el);
              return el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
            }),
          { message: String(width) },
        )
        .toBeGreaterThanOrEqual(120);
    }
  });

  test("refusals keep every value and name each field; the same email again → 'we already have it'", async ({
    page,
    shoot,
  }) => {
    test.slow(true, "six full-page shots at 320/390/1440");
    await page.goto("/join");
    const email = uniqueEmail("join-dup");
    await fillApplication(page, { email, phone: "+1 202 555 0143" });
    await page.getByTestId("join-companies-house").fill("1234");
    // No terms ticked, US phone, short Companies House number: three fields, one answer.
    await page.getByTestId("join-submit").click();
    await expect(page.getByTestId("join-error")).toHaveText("Please check the highlighted fields.");
    await expect(page.getByText("Enter a UK phone number")).toBeVisible();
    await expect(page.getByText("Companies House numbers have 8 characters")).toBeVisible();
    await expect(page.getByText("Please agree to the Shop Terms")).toBeVisible();
    await expect(page.getByTestId("join-phone")).toBeFocused();
    // Nothing typed was lost.
    await expect(page.getByTestId("join-business-name")).toHaveValue("Brew & Bloom Café");
    await expect(page.getByTestId("join-email")).toHaveValue(email);
    await expect(page.getByTestId("join-category")).toHaveValue("cafe");
    await shootWidths(page, shoot, "join-errors");

    await page.getByTestId("join-phone").fill("020 7946 0018");
    await page.getByTestId("join-companies-house").fill("");
    await page.getByTestId("join-terms").check();
    await page.getByTestId("join-submit").click();
    await expect(page.getByTestId("join-received")).toBeVisible();

    // A second application from the same address (another tab, different case) inside 24 hours.
    await page.goto("/join");
    await fillApplication(page, { email: email.toUpperCase(), business: "Another Café" });
    await page.getByTestId("join-terms").check();
    await page.getByTestId("join-submit").click();
    const already = page.getByTestId("join-already");
    await expect(already).toBeVisible();
    await expect(already).toContainText("We already have your application");
    await shootWidths(page, shoot, "join-already");
  });

  test("postcodes.io down: the typed address still goes through without a pin", async ({
    page,
  }) => {
    await page.goto("/join");
    await fillApplication(page, { email: uniqueEmail("join-nopc"), postcode: "ZZ1 1ZZ" });
    await page.getByTestId("join-postcode-find").click();
    await expect(page.getByTestId("join-postcode-note")).toHaveText(
      "We can't look up postcodes right now. You can still send your application without the pin.",
    );
    await expect(page.getByTestId("join-pin-empty")).toBeVisible();
    await page.getByTestId("join-terms").check();
    await page.getByTestId("join-submit").click();
    await expect(page.getByTestId("join-received")).toBeVisible();
  });

  test("[P5-14] the phone mock at 1440: the shop's name and its gold take one line each", async ({
    page,
    shoot,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/join");
    await page.evaluate(() => document.fonts.ready);
    const mock = page.getByTestId("join-phone-mock");
    for (const words of ["Brew & Bloom Café", "720 / 1,000 gold"]) {
      const lines = await mock.getByText(words, { exact: true }).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      });
      expect(lines, words).toBe(1);
    }
    // Readable (design review, 23 Dec): the name above the captions' 12 px, and the rows fill the screen to its padding.
    await expect(mock.getByText("Brew & Bloom Café", { exact: true })).toHaveCSS(
      "font-size",
      "14px",
    );
    const empty = await mock.evaluate((el) => {
      const screen = el.firstElementChild!.getBoundingClientRect();
      const last = [...el.querySelectorAll("span")].findLast(
        (s) => s.textContent === "My rewards",
      )!;
      return screen.bottom - last.getBoundingClientRect().bottom;
    });
    expect(empty, "empty space under the last row, px").toBeLessThanOrEqual(45);
    await shoot("join-phone-mock-1440", { fullPage: true });
  });
});
