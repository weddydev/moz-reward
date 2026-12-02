import { expect } from "./test";
import type { Page } from "@playwright/test";

/**
 * P2-09: a shop applies on /join as a visitor (the form's required fields, a Companies House number, the terms).
 * Map tiles are answered with a 404 so no request leaves the test. Used by the J10 spec and by portal-pages,
 * which needs a real application to open `/admin/applications/[id]`.
 */
export async function apply(page: Page, business: string, email: string): Promise<void> {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  await page.goto("/join");
  await page.getByTestId("join-business-name").fill(business);
  await page.getByTestId("join-category").selectOption("cafe");
  await page.getByTestId("join-owner-name").fill("Aisha Khan");
  await page.getByTestId("join-email").fill(email);
  await page.getByTestId("join-phone").fill("07911 123456");
  await page.getByTestId("join-address-1").fill("123 Camden High St");
  await page.getByTestId("join-town").fill("London");
  await page.getByTestId("join-postcode").fill("NW1 7JR");
  await page.getByTestId("join-companies-house").fill("SC123456");
  await page.getByTestId("join-terms").check();
  await page.getByTestId("join-submit").click();
  await expect(page.getByTestId("join-received")).toBeVisible();
  await page.unrouteAll({ behavior: "ignoreErrors" });
}
