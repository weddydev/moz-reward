import { randomUUID } from "node:crypto";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P0-13 AC3: the admin System page shows queue lag, outbox age, backups and quota usage from a local health
 * snapshot; admin owner only. Screens at 320, 390 and 1440 (TESTING §8).
 */
async function seedSnapshot(page: Page): Promise<void> {
  const res = await page.request.post("/api/test/ops-snapshot", {
    headers: testApiHeaders(),
    data: {},
  });
  expect(res.status()).toBe(200);
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("[P0-13] signed out: /admin/system sends you to staff sign-in and back", async ({ page }) => {
  await page.goto("/admin/system");
  await expect(page).toHaveURL(/\/staff\/sign-in\?returnTo=%2Fadmin%2Fsystem$/);
});

test("[P0-13] an admin who is not the owner gets the 403 page and no system data", async ({
  page,
  signInAs,
}) => {
  await signInAs("admin_support");
  const res = await page.goto("/admin/system");
  expect(res?.status()).toBe(403);
  await expect(
    page.getByRole("heading", { name: "You don't have access to this page" }),
  ).toBeVisible();
  // A portal-level deny renders no shell, no nav and none of the page (P0-12).
  await expect(page.locator("[data-portal]")).toHaveCount(0);
  await expect(page.getByText("Emails sent today")).toHaveCount(0);
  expect(await res?.text()).not.toContain("Emails sent today");
});

test("[P0-13] AC3: the admin owner sees status, queues, outbox, backups and quotas", async ({
  page,
  signInAs,
  shoot,
}) => {
  await signInAs("admin_owner");
  await seedSnapshot(page);
  await page.goto("/admin/system");
  await expect(page.getByRole("heading", { level: 1, name: "System" })).toBeVisible();
  await expect(
    page.getByText(/^Snapshot from \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}/),
  ).toBeVisible();
  for (const label of ["Database", "Redis (queue)", "Scheduler"]) {
    await expect(page.getByRole("listitem").filter({ hasText: label })).toBeVisible();
  }
  await expect(
    page.getByRole("region", { name: "Queues" }).getByRole("cell", { name: "email" }),
  ).toBeVisible();
  await expect(page.getByText("Oldest waiting").first()).toBeVisible();
  await expect(page.getByText("Emails sent today")).toBeVisible();
  await expect(page.getByText(/of [\d,]+ \(\d+%\)|Not counted yet/).first()).toBeVisible();
  await expect(page.getByText("Not set up yet (comes with staging)")).toBeVisible();
  // P2-15 step D: the worker row (the seeded snapshot is fresh), failed jobs and the integrity card.
  await expect(page.getByTestId("worker-row")).toHaveAttribute("data-stale", "false");
  await expect(page.getByTestId("worker-row")).toHaveText(/^Worker running · last seen /);
  await expect(page.getByRole("region", { name: "Failed jobs" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Data integrity" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run reconciliation now" })).toBeVisible();
  await shoot("system-page", { fullPage: true });
  if (test.info().project.name === "chromium") {
    await page.setViewportSize({ width: 320, height: 720 });
    await shoot("system-page-320", { fullPage: true });
  }
});

test("[P5-12] C-305: the owner sees requests per route for the last hour, by route pattern only", async ({
  page,
  signInAs,
  shoot,
}) => {
  await signInAs("admin_owner");
  await seedSnapshot(page);
  const res = await page.request.post("/api/test/route-stats", {
    headers: testApiHeaders(),
    data: {},
  });
  expect(res.status()).toBe(200);
  expect(((await res.json()) as { samples: number }).samples).toBe(4);
  await page.goto("/admin/system");
  const card = page.getByTestId("route-stats");
  await expect(card.getByRole("heading", { level: 2, name: "Requests, last hour" })).toBeVisible();
  await expect(card.getByText(/\(read (just now|\d+ s ago)\)/)).toBeVisible();
  const table = card.getByRole("region", { name: "Requests per route, last hour" });
  const shopRow = table.getByRole("row").filter({ hasText: "GET /s/[code]" });
  await expect(shopRow).toBeVisible();
  await expect(shopRow.getByRole("cell").nth(2)).toHaveText(/^\d+$/);
  const ready = table.getByRole("row").filter({ hasText: "GET /api/health/ready" });
  await expect(ready.getByText(/^\d+(\.\d)?%$/)).toBeVisible();
  // The shop codes in the paths never reach the page (only the pattern does).
  await expect(page.getByText(/E2ECODE/)).toHaveCount(0);
  if (test.info().project.name === "chromium") {
    await card.scrollIntoViewIfNeeded();
    await shoot("system-page-route-stats");
    await page.setViewportSize({ width: 320, height: 720 });
    await card.scrollIntoViewIfNeeded();
    await shoot("system-page-route-stats-320");
  }
});

test.describe("[P2-15] System page: failed jobs and integrity", () => {
  test("the owner retries one dead letter, discards another, can only discard an erased one, and queues a reconciliation", async ({
    page,
    signInAs,
    shoot,
  }) => {
    // A long journey (two full-page shots, three actions): WebKit iphone14 under a CI shard's load ran out of the
    // default 30 s at the last click (CI 47489866766, KI-316).
    test.setTimeout(90_000);
    await signInAs("admin_owner");
    await seedSnapshot(page);
    // Unique per test run: parallel workers (two projects, or --repeat-each) can start in the same millisecond, and
    // `Date.now()` names then listed each job twice (strict-mode violation, CI 47489866766 confirm-flakes; KI-316).
    const tag = randomUUID().slice(0, 13);
    const names = {
      retry: `e2e-retry-${tag}`,
      discard: `e2e-discard-${tag}`,
      erased: `e2e-erased-${tag}`,
    };
    const res = await page.request.post("/api/test/failed-jobs", {
      headers: testApiHeaders(),
      data: {
        jobs: [
          { jobName: names.retry, error: "Error: smtp refused" },
          { jobName: names.discard, error: "Error: template missing" },
          { jobName: names.erased, error: "Error: smtp refused", erased: true },
        ],
      },
    });
    expect(res.status()).toBe(200);

    await page.goto("/admin/system");
    await expect(page.getByRole("heading", { level: 1, name: "System" })).toBeVisible();
    const worker = page.getByTestId("worker-row");
    await expect(worker).toHaveAttribute("data-stale", "false");
    await expect(worker).toHaveText(/^Worker running · last seen /);
    const table = page.getByTestId("failed-jobs");
    const row = (name: string) => table.getByTestId("failed-job-row").filter({ hasText: name });
    // KI-20: click only once React owns the buttons.
    await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");

    // Erased data: discard only, with the reason beside it.
    await expect(row(names.erased)).toContainText("Data erased: discard only");
    await expect(row(names.erased).getByTestId("failed-job-retry")).toHaveCount(0);
    await expect(row(names.erased).getByTestId("failed-job-discard")).toBeVisible();

    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await expect(row(names.retry)).toBeVisible();
      await noHorizontalScroll(page);
      await shoot(`system-${String(width)}`, { fullPage: true });
    }

    // Retry: the row says "Retrying" and offers nothing more until the worker reports back.
    await row(names.retry).getByTestId("failed-job-retry").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText(`Retrying email:${names.retry}.`),
    ).toBeVisible();
    await expect(row(names.retry).getByTestId("failed-job-status")).toHaveText("Retrying");
    await expect(row(names.retry).getByTestId("failed-job-discard")).toHaveCount(0);

    // Discard: final.
    await row(names.discard).getByTestId("failed-job-discard").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText(`email:${names.discard} discarded.`),
    ).toBeVisible();
    await expect(row(names.discard).getByTestId("failed-job-status")).toHaveText("Discarded");
    await expect(row(names.discard).getByTestId("failed-job-retry")).toHaveCount(0);

    // Integrity: the run is queued for the worker.
    await expect(page.getByRole("heading", { level: 2, name: "Data integrity" })).toBeVisible();
    await page.getByTestId("integrity-run").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText("Reconciliation queued. Reload in a few minutes to see its results."),
    ).toBeVisible();
  });
});
