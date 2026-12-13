import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P4-10 (FOLLOWUPS L130, production build): Settings open in two tabs. A Profile save from the tab that still shows
 * the old profile is refused with "changed somewhere else … reload" instead of silently undoing the other tab's
 * save; after a reload it shows the other tab's change and saves. Screenshots of the refusal at 320, 390 and 1440.
 */

/** A 1×1 grey PNG stands in for every OSM tile (the Location card's map). */
const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN48eQOAAVgAqmDUDTiAAAAAElFTkSuQmCC",
  "base64",
);
const CHANGED =
  "Your profile was changed somewhere else (another tab or device). Reload the page to see it, then save again.";

const toasts = (page: Page) => page.locator('[aria-label="Notifications"]');

async function openSettings(page: Page): Promise<void> {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: TILE }),
  );
  await page.goto("/dashboard/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
}

test("[P4-10] two tabs: the stale tab's Profile save is refused (reload), never undoing the other tab's name", async ({
  page,
  context,
  signInAs,
  shoot,
}) => {
  await signInAs("owner");
  const stale = page;
  await openSettings(stale);
  const original = await stale.getByLabel("Shop name").inputValue();

  // The other tab renames the shop.
  const other = await context.newPage();
  await openSettings(other);
  await other.getByLabel("Shop name").fill(`${original} Two`);
  await other.getByTestId("settings-profile-save").click();
  await expect(toasts(other).getByText("Profile saved.")).toBeVisible();
  await other.close();

  // The stale tab still shows the old name; its description save is refused and nothing it typed is lost.
  await expect(stale.getByLabel("Shop name")).toHaveValue(original);
  const refusal = toasts(stale).getByText(CHANGED);
  for (const width of [320, 390, 1440]) {
    // One refusal per width: the previous one's toast (3.6 s) has gone first, so this one is this save's.
    await expect(refusal).toHaveCount(0, { timeout: 10_000 });
    await stale.setViewportSize({ width, height: 900 });
    await stale.getByLabel("Description").fill(`Fresh flowers, seen at ${String(width)} px.`);
    await stale.getByTestId("settings-profile-save").click();
    await expect(refusal).toBeVisible();
    await expect(stale.getByLabel("Description")).toHaveValue(
      `Fresh flowers, seen at ${String(width)} px.`,
    );
    await shoot(`settings-profile-stale-${String(width)}`, { fullPage: false });
  }

  // After a reload the tab shows the other tab's name, and its own save goes through.
  await stale.reload();
  await expect(stale.getByLabel("Shop name")).toHaveValue(`${original} Two`);
  await stale.getByLabel("Description").fill("Fresh flowers.");
  await stale.getByTestId("settings-profile-save").click();
  await expect(toasts(stale).getByText("Profile saved.")).toBeVisible();
  await stale.reload();
  await expect(stale.getByLabel("Shop name")).toHaveValue(`${original} Two`);
  await expect(stale.getByLabel("Description")).toHaveValue("Fresh flowers.");
});
