import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-16 step B (FOLLOWUPS UI/design/QA batch): the screens it changed, at the CLAUDE.md screenshot widths, with
 * the layout checks the fixes are about. Chromium only: the shots are evidence to inspect, and the behaviours are
 * CSS and markup the unit tests pin; the full 5-project run (phase gate) covers every browser.
 */
async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const at = async (page: Page, width: number): Promise<void> => {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
};

test.describe("[P2-16] UI polish batch (step B)", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "evidence shots: one browser");
  });

  test("owner screens: KPI cards, tabs scroll cue, ghost buttons, photos, kit link at 320, 390 and 1440", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(180_000);
    await signInAs("owner");
    await page.goto("/dashboard");
    // Every project runs as a UK browser (playwright.config.ts: locale en-GB, Europe/London).
    expect(
      await page.evaluate(() => [
        navigator.language,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ]),
    ).toEqual(["en-GB", "Europe/London"]);
    for (const [name, path] of [
      ["overview", "/dashboard"],
      ["analytics", "/dashboard/analytics"],
      ["requests", "/dashboard/requests"],
      ["customers", "/dashboard/customers"],
      ["staff", "/dashboard/staff"],
      ["settings", "/dashboard/settings"],
      ["kit", "/dashboard/kit"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
      for (const width of [320, 390, 1440]) {
        await at(page, width);
        await noHorizontalScroll(page);
        if (name === "requests" && width === 320) {
          // The tab strip is wider than the screen: it fades at the end with more tabs.
          await expect(page.locator(".m-seg-scroll").first()).toHaveAttribute(
            "data-overflow",
            /end|both/,
          );
        }
        await shoot(`${name}-${String(width)}`);
      }
      await at(page, 1440);
    }
  });

  test("admin screens: filters fold below md, system words, audit labels, content width at 320 and 1440", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(180_000);
    await signInAs("admin_owner");
    for (const [name, path] of [
      ["admin-overview", "/admin"],
      ["admin-shops", "/admin/shops"],
      ["admin-audit", "/admin/audit"],
      ["admin-system", "/admin/system"],
      ["admin-content", "/admin/content"],
      ["admin-team", "/admin/team"],
      ["admin-plans", "/admin/plans"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
      for (const width of [320, 1440]) {
        await at(page, width);
        await noHorizontalScroll(page);
        if (name === "admin-shops" || name === "admin-audit") {
          const more = page.getByRole("button", { name: /^Filters/ });
          if (width === 320) {
            await expect(more).toBeVisible();
            // The toggle's label lines up with the fields' left edge (design review D1, 7 Dec: it sat ~9 px left).
            // The ghost's content starts after its padding (its icon is trailing, after the label).
            const offset = await more.evaluate((b) => {
              const grid = b.parentElement?.parentElement;
              if (!grid) return Number.NaN;
              const start =
                grid.getBoundingClientRect().left +
                Number.parseFloat(getComputedStyle(grid).paddingLeft);
              const content =
                b.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(b).paddingLeft);
              return Math.round(content - start);
            });
            expect(
              Math.abs(offset),
              `Filters label ${String(offset)} px from the fields`,
            ).toBeLessThanOrEqual(1);
          } else await expect(more).toBeHidden();
        }
        if (name === "admin-system") await expect(page.getByText(/\b0 s ago\b/)).toHaveCount(0);
        await shoot(`${name}-${String(width)}`);
      }
      await at(page, 1440);
    }
  });
});
