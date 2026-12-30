import { demoModeOn } from "./support/demo-mode";
import { expect, test, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * DI-01 (production build): a shop outside the UK applies on `/join` (phase DI, the international demo). Demo mode
 * is turned on for this spec's own requests only (`x-test-flags: demo-mode` behind the test-API walls; the shared
 * E2E server keeps it off, so every other spec and the visual job see today's UK-only page). Without the header the
 * page has no Country field. Screenshots at 320, 390 and 1440 (.artifacts/screens/DI-01).
 */

const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN48eQOAAVgAqmDUDTiAAAAAElFTkSuQmCC",
  "base64",
);

async function routeTiles(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route("https://tile.openstreetmap.org/**", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "image/png", body: TILE });
  });
  return asked;
}

/** The empty form's labels that don't fit their field at 320 px (they end in "…"). */
async function cutLabels(page: Page): Promise<string[]> {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 900 });
  const cut = await page.locator(".m-field label").evaluateAll((labels) => {
    return labels.filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent);
  });
  if (before) await page.setViewportSize(before);
  return cut;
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

test.describe("[DI-01] /join outside the UK", () => {
  test("demo mode off: no Country field, the UK form as before", async ({ page }) => {
    await routeTiles(page);
    await page.goto("/join");
    await expect(page.getByTestId("join-submit")).toBeEnabled();
    await expect(page.getByTestId("join-country")).toHaveCount(0);
    await expect(page.getByTestId("join-postcode-find")).toBeVisible();
  });

  test("a Saudi shop applies with a pin in Riyadh and no postal code", async ({ page, shoot }) => {
    test.slow(true, "six full-page shots at 320/390/1440");
    await demoModeOn(page);
    const tiles = await routeTiles(page);
    await page.goto("/join");
    await expect(page.getByTestId("join-submit")).toBeEnabled();
    const country = page.getByTestId("join-country");
    await expect(country).toHaveValue("GB");
    await expect(page.getByTestId("join-pin-empty")).toBeVisible();

    await country.selectOption("SA");
    // No lookup outside the UK: the map opens on Riyadh at once, the postal code is optional.
    await expect(page.getByTestId("join-postcode-find")).toHaveCount(0);
    await expect(page.getByTestId("join-pin-map")).toBeVisible();
    await expect(page.getByText("Optional. Like 12271.")).toBeVisible();
    await expect(page.getByLabel("Company number")).toHaveAccessibleDescription(
      "Optional. Your Commercial Registration (CR) number.",
    );
    expect(await cutLabels(page), "labels cut at 320").toEqual([]);
    await expect.poll(() => tiles.length).toBeGreaterThan(0);

    const email = uniqueEmail("join-sa");
    await page.getByTestId("join-business-name").fill("Riyadh Roasters");
    await page.getByTestId("join-category").selectOption("cafe");
    await page.getByTestId("join-owner-name").fill("Faisal Al-Harbi");
    await page.getByTestId("join-email").fill(email);
    await page.getByTestId("join-phone").fill("011 234 5678");
    await page.getByTestId("join-address-1").fill("King Fahd Road");
    await page.getByTestId("join-town").fill("Riyadh");
    // IC-4: the person applying is 18 or over; said in the terms box outside the UK only.
    await page
      .getByRole("checkbox", { name: /^I am 18 or over and agree to the Moz Rewards/ })
      .check();

    // Sent without placing the pin → the pin is asked for, every value kept.
    await page.getByTestId("join-submit").click();
    await expect(page.getByTestId("join-pin-error")).toHaveText("Place the pin on your shop.");
    await expect(page.getByTestId("join-email")).toHaveValue(email);
    await shootWidths(page, shoot, "join-sa-pin-needed");

    // The owner nudges the pin onto the shop (arrow keys move it, as dragging does).
    const map = page.getByTestId("join-pin-map");
    await map.focus();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByTestId("join-pin-error")).toHaveCount(0);
    await shootWidths(page, shoot, "join-sa-filled");

    await page.getByTestId("join-submit").click();
    const received = page.getByTestId("join-received");
    await expect(received).toBeVisible();
    await expect(received).toContainText(email);
    await shootWidths(page, shoot, "join-sa-received");
  });

  test("back to the UK, the UK rules return: postcode lookup and the Find button", async ({
    page,
  }) => {
    await demoModeOn(page);
    await routeTiles(page);
    await page.goto("/join");
    await expect(page.getByTestId("join-submit")).toBeEnabled();
    const country = page.getByTestId("join-country");
    await country.selectOption("PK");
    await expect(page.getByTestId("join-pin-map")).toBeVisible();
    await country.selectOption("GB");
    await expect(page.getByTestId("join-pin-map")).toHaveCount(0);
    await expect(page.getByTestId("join-postcode-find")).toBeVisible();
    await page.getByTestId("join-postcode").fill("nw17jr");
    await page.getByTestId("join-postcode-find").click();
    await expect(page.getByTestId("join-postcode")).toHaveValue("NW1 7JR");
    await expect(page.getByTestId("join-pin-map")).toBeVisible();
  });
});
