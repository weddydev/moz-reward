import { trackRsc } from "./support/rsc";
import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P4-10 (FOLLOWUPS L130, production build): Settings open in two tabs. A Profile save from the tab that still shows
 * the old profile is refused with "changed somewhere else … reload" instead of silently undoing the other tab's
 * save; after a reload it shows the other tab's change and saves. Screenshots of the refusal at 320, 390 and 1440.
 *
 * CI 49054877373 (WebKit + iPhone 14): text typed before the Profile card hydrated was wiped (KI-137, now gated),
 * a close or reload cut the save's `router.refresh()` short ("Failed to fetch RSC payload", KI-52/KI-107), and the
 * live resizes held WebKit's rendering back (KI-104).
 */

/** A 1×1 grey PNG stands in for every OSM tile (the Location card's map). */
const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN48eQOAAVgAqmDUDTiAAAAAElFTkSuQmCC",
  "base64",
);
const CHANGED =
  "Your profile was changed somewhere else (another tab or device). Reload the page to see it, then save again.";

const toasts = (page: Page) => page.locator('[aria-label="Notifications"]');

/** Waits until React owns the page: a fill before the cards hydrate is wiped (KI-137). */
async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );
}

async function openSettings(page: Page): Promise<ReturnType<typeof trackRsc>> {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: TILE }),
  );
  const rsc = trackRsc(page);
  await page.goto("/dashboard/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await hydrated(page);
  return rsc;
}

test("[P4-10] two tabs: the stale tab's Profile save is refused (reload), never undoing the other tab's name", async ({
  page,
  context,
  browserName,
  signInAs,
  shoot,
}) => {
  // Four loads, three shots and three toasts waited out (3.6 s each) ran past 30 s on pixel7 beside other workers
  // (KI-10). Every wait inside keeps its own limit.
  test.setTimeout(60_000);
  // Live resizes for the shots on Chromium only (KI-104): WebKit shoots the size it loaded at.
  const chromium = browserName === "chromium";
  await signInAs("owner");
  const stale = page;
  const staleRsc = await openSettings(stale);
  const original = await stale.getByLabel("Shop name").inputValue();

  // The other tab renames the shop.
  const other = await context.newPage();
  const otherRsc = await openSettings(other);
  await other.getByLabel("Shop name").fill(`${original} Two`);
  const renamed = otherRsc.mark();
  await other.getByTestId("settings-profile-save").click();
  await expect(toasts(other).getByText("Profile saved.")).toBeVisible();
  // The save's refresh finishes before the tab closes (KI-52).
  await otherRsc.refreshed(renamed);
  await other.close();
  await stale.bringToFront();

  // The stale tab still shows the old name; its description save is refused and nothing it typed is lost.
  await expect(stale.getByLabel("Shop name")).toHaveValue(original);
  const refusal = toasts(stale).getByText(CHANGED);
  for (const width of chromium ? [320, 390, 1440] : [null]) {
    // One refusal per width: the previous one's toast (3.6 s) has gone first, so this one is this save's.
    await expect(refusal).toHaveCount(0, { timeout: 10_000 });
    if (width !== null) await stale.setViewportSize({ width, height: 900 });
    const typed = `Fresh flowers, seen at ${width === null ? "load size" : `${String(width)} px`}.`;
    await stale.getByLabel("Description").fill(typed);
    await stale.getByTestId("settings-profile-save").click();
    await expect(refusal).toBeVisible();
    await expect(stale.getByLabel("Description")).toHaveValue(typed);
    await shoot(
      width === null ? "settings-profile-stale" : `settings-profile-stale-${String(width)}`,
      { fullPage: false },
    );
  }

  // After a reload the tab shows the other tab's name, and its own save goes through.
  await stale.reload();
  await expect(stale.getByLabel("Shop name")).toHaveValue(`${original} Two`);
  await hydrated(stale);
  await stale.getByLabel("Description").fill("Fresh flowers.");
  const described = staleRsc.mark();
  await stale.getByTestId("settings-profile-save").click();
  await expect(toasts(stale).getByText("Profile saved.")).toBeVisible();
  await staleRsc.refreshed(described);
  await stale.reload();
  await expect(stale.getByLabel("Shop name")).toHaveValue(`${original} Two`);
  await expect(stale.getByLabel("Description")).toHaveValue("Fresh flowers.");
});
