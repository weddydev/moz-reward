import { readFile } from "node:fs/promises";
import { TOTP } from "otpauth";
import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-15 step C on the production build (plan docs/phases/P2-15-plan.md §3, §10, §11 E2E): the admin owner's Audit
 * log. Filters from the URL (a GET form), a row's details in the side panel, and "Export CSV": a fresh code for these
 * filters, then the file downloads (formula-safe, typed text left out). Screenshots 320 and 1440
 * (.artifacts/screens/P2-15). Step F adds the audit filter after a team invite to the admin journey. Every
 * server-side rule: tests/integration/audit-log-viewer.test.ts; who may do what: tests/authz/audit.authz.test.ts.
 */

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("[P2-15] admin Audit log", () => {
  // WebKit reports the form POST that turns into the CSV download as a failed request (KI-124: "Frame load
  // interrupted", or "Provisional navigation canceled." under the file CSP); the download completes (asserted below).
  test.use({
    guardAllow: [
      /^requestfailed: POST \S+\/api\/admin\/audit\/export (Frame load interrupted|Provisional navigation canceled\.)$/,
    ],
  });

  test("the owner filters by action, opens a row, and exports the same filters behind a step-up", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });

    // The first visit is itself an admin.read; the second finds it.
    await page.goto("/admin/audit");
    await expect(page.getByRole("heading", { level: 1, name: "Audit log" })).toBeVisible({
      timeout: 15_000,
    });
    const filters = page.getByTestId("audit-filters");
    // [P2-16] Below md the extra filters fold behind "Filters (n)" (D10).
    const more = filters.getByRole("button", { name: /^Filters/ });
    if (await more.isVisible()) {
      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "true");
    }
    await filters.getByLabel("Action").selectOption("admin.read");
    await filters.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/[?&]action=admin\.read(&|$)/);
    const rows = page.locator('[data-testid="audit-row"][data-action="admin.read"]');
    await expect(rows.first()).toBeVisible();
    await expect(
      page.locator("[data-testid='audit-row']:not([data-action='admin.read'])"),
    ).toHaveCount(0);
    // Other specs' owners read pages too (one shared E2E database): narrow to this owner's own reads.
    await page.goto(`/admin/audit?action=admin.read&actorId=${owner.userId}`);
    // The page streams in hidden under its loading.tsx; Linux WebKit can hold the reveal frame for 6 s (KI-322).
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });

    await rows.first().click();
    const panel = page.getByRole("dialog", { name: "Admin read" });
    await expect(panel.getByTestId("audit-detail")).toContainText("audit_logs");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // A filter that matches nothing shows the empty state.
    await page.goto(`/admin/audit?action=admin.read&entityId=no-such-entity`);
    await expect(page.getByTestId("audit-empty")).toBeVisible({ timeout: 15_000 });

    const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.goto("/admin/audit?action=admin.read");
      await expect(rows.first()).toBeVisible({ timeout: 15_000 });
      await noHorizontalScroll(page);
      await shoot(`audit-${String(width)}`, { fullPage: true });
    }
    if (home) await page.setViewportSize(home);

    // Export: a wrong code is refused; the right one downloads the CSV for these filters.
    await page.getByTestId("audit-export").click();
    const stepUp = page.getByRole("dialog", { name: "Confirm it's you" });
    const code = page.getByTestId("audit-export-step-up-code");
    await code.fill(totp.generate() === "000000" ? "111111" : "000000");
    await page.getByTestId("audit-export-step-up-confirm").click();
    await expect(stepUp).toContainText("That code didn't work.");
    await code.fill(totp.generate());
    const download = page.waitForEvent("download");
    await page.getByTestId("audit-export-step-up-confirm").click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^moz-rewards-audit-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    // saveAs, not path(): the gate's browsers run in the Linux container, where path() isn't available.
    const path = test.info().outputPath("audit-export.csv");
    await file.saveAs(path);
    const csv = (await readFile(path, "utf8")).replace(/^﻿/, "");
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("at,actor_id,actor_role,action,entity,entity_id,meta");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(1)) expect(line).toContain(",admin.read,");
  });
});
