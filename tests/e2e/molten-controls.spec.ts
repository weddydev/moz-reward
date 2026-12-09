import { type Page } from "@playwright/test";
import {
  animates,
  describeAnimations,
  moves,
  recordAnimations,
  started,
} from "./support/animations";
import { expect, test } from "./support/test";

/**
 * PD-04 (DESIGN §6.3, §7.4): Molten buttons, the heart toggle and the toast on the production build — the
 * behaviour the parity harness can't see (keyboard, touch, double clicks, long labels, reduced motion, targets,
 * focus) and the screens for inspection. Pixel and motion parity: tests/parity.
 */
async function open(page: Page, path = "/dev/molten"): Promise<void> {
  await page.goto(path);
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  // /dev/* pages sit in their own Suspense boundary (app/dev/layout.tsx), so a section can hydrate after the root
  // marks <html data-hydrated> (C-20): a click before that finds no handler. LabSection marks itself
  // `data-hydrating` until React owns it (CI 48201056630: the double click never rolled, class stayed bare 5 s).
  await expect(page.locator("[data-hydrating]")).toHaveCount(0, { timeout: 15_000 });
}

const molten = (page: Page) => page.locator('[data-parity="molten-button"]');
const heart = (page: Page) => page.getByRole("button", { name: "Save offer" });

test("[PD-04] keyboard: Enter on the molten button ripples from the centre, rolls the label and toasts", async ({
  page,
}) => {
  await open(page);
  const btn = molten(page);
  // The Molten focus ring is visible on keyboard focus (PD-03 reference ring). A key press first, so the focus
  // counts as keyboard focus; focus and check together until both hold: /dev/molten streams its sections in
  // after hydration, and a button swapped in under the test isn't the one it focused (CI 45167467906, flaky).
  await page.keyboard.press("Shift");
  await expect(async () => {
    await btn.focus();
    await expect(btn).toBeFocused({ timeout: 500 });
    await expect(btn).toHaveCSS("outline-style", "solid", { timeout: 500 });
  }).toPass({ timeout: 5_000 });
  // Watch first (awaited), press second, then read what the watcher saw.
  await btn.evaluate((el) => {
    const w = window as unknown as {
      __ripple?: { left: number; top: number; w: number; h: number; d: number };
    };
    new MutationObserver((records, obs) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof HTMLElement && n.classList.contains("m-ripple")) {
            obs.disconnect();
            const b = el.getBoundingClientRect();
            w.__ripple = {
              left: parseFloat(n.style.left),
              top: parseFloat(n.style.top),
              w: b.width,
              h: b.height,
              d: parseFloat(n.style.width),
            };
          }
    }).observe(el, { childList: true });
  });
  await page.keyboard.press("Enter");
  const handle = await page.waitForFunction(
    () => (window as unknown as { __ripple?: unknown }).__ripple ?? null,
  );
  const r = (await handle.jsonValue()) as {
    left: number;
    top: number;
    w: number;
    h: number;
    d: number;
  };
  // Centred: the ripple's centre is the button's centre.
  expect(Math.abs(r.left + r.d / 2 - r.w / 2)).toBeLessThan(1);
  expect(Math.abs(r.top + r.d / 2 - r.h / 2)).toBeLessThan(1);
  await expect(page.getByRole("button", { name: "+80 gold added" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Notifications" })
      .getByText("80 gold added at Brew & Bloom Café"),
  ).toBeVisible();
  // Back to the idle label after 1.7 s.
  await expect(page.getByRole("button", { name: "Collect gold" })).toBeVisible({ timeout: 4_000 });
});

test("[PD-04] double click: the label roll restarts cleanly and settles once (one celebration: unit test)", async ({
  page,
}) => {
  await open(page);
  await molten(page).dblclick();
  await expect(molten(page)).toHaveClass(/(^|\s)ok(\s|$)/);
  await expect(page.getByRole("button", { name: "+80 gold added" })).toBeVisible();
  await expect(molten(page)).not.toHaveClass(/(^|\s)ok(\s|$)/, { timeout: 4_000 });
  await expect(page.getByRole("button", { name: "Collect gold" })).toBeVisible();
});

test("[PD-04] touch: no magnetic lean, no sticky hover light; the heart toggles with aria-pressed", async ({
  page,
}) => {
  test.skip(
    test.info().project.name !== "pixel7" && test.info().project.name !== "iphone14",
    "touch devices",
  );
  await open(page);
  await molten(page).tap();
  expect(
    await molten(page).evaluate((el) => (el as HTMLElement).style.getPropertyValue("--tx")),
  ).toBe("");
  const glow = await molten(page).evaluate((el) => getComputedStyle(el, "::after").opacity);
  expect(glow).toBe("0");
  await heart(page).tap();
  await expect(heart(page)).toHaveAttribute("aria-pressed", "true");
  await heart(page).tap();
  await expect(heart(page)).toHaveAttribute("aria-pressed", "false");
});

test("[PD-04] fine pointer: the molten button leans toward the cursor within ±8 / ±6 px and settles on leave", async ({
  page,
}) => {
  test.skip(
    test.info().project.name !== "desktop1440" && test.info().project.name !== "chromium",
    "fine pointer",
  );
  await open(page);
  await molten(page).scrollIntoViewIfNeeded();
  // Events at computed points, through the production listener: a real cursor races the lean itself (the button
  // moves up to 8 px under it, the tile lifts 4 px on hover), which made hit-testing flaky (22 Nov).
  const lean = await molten(page).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = (x: number, y: number) => ({
      clientX: r.left + x,
      clientY: r.top + y,
      pointerType: "mouse",
      bubbles: true,
    });
    el.dispatchEvent(new PointerEvent("pointermove", at(r.width - 14, r.height / 2 + 8)));
    const moved = [el.style.getPropertyValue("--tx"), el.style.getPropertyValue("--ty")];
    el.dispatchEvent(new PointerEvent("pointermove", at(r.width + 400, r.height + 400)));
    const capped = [el.style.getPropertyValue("--tx"), el.style.getPropertyValue("--ty")];
    el.dispatchEvent(new PointerEvent("pointerleave", at(-10, -10)));
    const left = [el.style.getPropertyValue("--tx"), el.style.getPropertyValue("--ty")];
    return { w: r.width, h: r.height, moved, capped, left };
  });
  const clamp = (lo: number, hi: number, v: number): number => Math.max(lo, Math.min(hi, v));
  expect(lean.moved).toEqual([
    `${clamp(-8, 8, (lean.w - 14 - lean.w / 2) * 0.1).toFixed(1)}px`,
    `${clamp(-6, 6, 8 * 0.25).toFixed(1)}px`,
  ]);
  expect(lean.capped).toEqual(["8.0px", "6.0px"]); // never more than ±8 / ±6
  expect(lean.left).toEqual(["0px", "0px"]); // settles on leave
});

test("[PD-04] targets ≥ 44 px, long labels never overflow, loading keeps the width; axe clean", async ({
  page,
}) => {
  await open(page, "/dev/ui");
  const buttons = page.locator(".m-btn, .m-ico-btn").filter({ visible: true });
  await expect(buttons.first()).toBeVisible();
  const count = await buttons.count();
  expect(count).toBeGreaterThan(5);
  for (let i = 0; i < count; i++) {
    const b = await buttons.nth(i).boundingBox();
    expect(b?.height ?? 0, `button ${String(i)}`).toBeGreaterThanOrEqual(44);
  }
  const long = page.getByRole("button", { name: /Request points from Brew & Bloom Café/ });
  await long.scrollIntoViewIfNeeded();
  // The label box inside the button, the button inside the viewport (scrollWidth would count the molten fill's
  // 300%-wide flowing layer, which the button clips on purpose).
  const fits = await long.evaluate((el) => {
    const b = el.getBoundingClientRect();
    const t = (el.querySelector(".m-txt") ?? el).getBoundingClientRect();
    return t.left >= b.left && t.right <= b.right && b.left >= 0 && b.right <= window.innerWidth;
  });
  expect(fits).toBe(true);
  // Loading keeps the label in layout, hidden, so the width stays (the gallery's loading states).
  const loading = page.locator('.m-btn[aria-busy="true"]');
  await expect(loading.first()).toBeVisible();
  // Every variant hides its label while busy (the ghost's sits in its underline wrapper).
  for (const label of await loading.locator(".m-txt, .m-lbl, .u").all())
    await expect(label).toHaveCSS("opacity", "0");
});

test("[PD-04] reduced motion: the press still works, the heart just fills, the toast only fades", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recordAnimations(page);
  await open(page);
  await expect(page.locator("html")).toHaveClass(/(^|\s)rm(\s|$)/);
  await heart(page).click();
  await expect(heart(page)).toHaveAttribute("aria-pressed", "true");
  expect(await heart(page).locator(".m-dot").count()).toBe(0);
  const toast = page.locator("li.m-toast").first();
  await expect(toast).toBeVisible();
  // Started on the toast (recorded from the page's first script, so one that already ended still counts): a fade,
  // and nothing that moves. A script animation counts at any length; a CSS one from 1 ms (the reduced-motion rule
  // shortens CSS animations to 0.001 ms, an instant jump).
  const onToast = await started(page, "li.m-toast, li.m-toast *");
  const log = describeAnimations(onToast);
  expect(
    describeAnimations(
      onToast.filter(
        (a) => moves(a) && (a.source === "script" || a.timing.duration + a.timing.delay >= 1),
      ),
    ),
    `animations that move the toast under reduced motion:\n${log}`,
  ).toBe("");
  expect(
    onToast.some((a) => animates(a, "opacity")),
    `the toast's fade was started:\n${log}`,
  ).toBe(true);
});

// One test per page (C-83, KI-10): both pages in one test ran past its 30 s on Linux WebKit, where each resize and
// shot waits seconds for a frame (spec-repeat 47560991205: 2 of 10 timed out).
for (const path of ["/dev/molten", "/dev/ui"]) {
  test(`[PD-04] ${path} at 320, 390 and 1440: no horizontal scroll (screens for inspection)`, async ({
    page,
    shoot,
  }) => {
    // Both engines (design review M7): Chromium in the gate, WebKit on CI and the Mac.
    test.skip(
      !["chromium", "webkit"].includes(test.info().project.name),
      "inspection screens: one project per engine",
    );
    // Three resizes and two to four shots can't be split further without repeating the page load; Linux WebKit
    // starves frames after each resize (KI-10), so the page gets 60 s.
    test.setTimeout(60_000);
    await open(page, path);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      const overflowNow = (): Promise<number> =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      // The settled layout counts (KI-10, C-83): a LiquidChoice's blob is placed in px by a ResizeObserver,
      // which Linux WebKit runs seconds after a resize, so its blob stuck out 44 px at 320 until then.
      await expect
        .poll(overflowNow, { timeout: 15_000 })
        .toBeLessThanOrEqual(0)
        .catch(() => undefined);
      const overflow = await overflowNow();
      // On failure, name what sticks out past the viewport and isn't clipped.
      const culprits =
        overflow > 0
          ? await page.evaluate(() => {
              const vw = document.documentElement.clientWidth;
              const clips = (el: Element): boolean => {
                const cs = getComputedStyle(el);
                return cs.overflowX !== "visible" || /paint|strict|content/.test(cs.contain);
              };
              // Only what is not clipped by an ancestor can widen the page.
              const unclipped = (el: Element): boolean => {
                for (let a = el.parentElement; a && a !== document.body; a = a.parentElement)
                  if (clips(a)) return false;
                return true;
              };
              const name = (el: Element | null): string =>
                el
                  ? `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").trim().split(/\s+/).slice(0, 4).join(".")}`
                  : "-";
              return [...document.querySelectorAll("body *")]
                .filter((el) => el.getBoundingClientRect().right > vw + 0.5 && unclipped(el))
                .slice(0, 8)
                .map((el) => {
                  const r = el.getBoundingClientRect();
                  return `${name(el)} in ${name(el.parentElement)} right ${String(Math.round(r.right))} width ${String(Math.round(r.width))} ${getComputedStyle(el).position}`;
                })
                .join("\n");
            })
          : "";
      expect(
        overflow,
        `${path} at ${String(width)}; past the viewport:\n${culprits}`,
      ).toBeLessThanOrEqual(0);
      if (path === "/dev/molten") {
        await page.locator('[data-parity="tile"]').scrollIntoViewIfNeeded();
        await shoot(`molten-buttons-${String(width)}`, { fullPage: false });
        // The focus ring on the molten button, by keyboard.
        await molten(page).focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(molten(page)).toBeFocused();
        await shoot(`molten-focus-${String(width)}`, { fullPage: false });
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
        });
      } else {
        await page.getByText("Actions", { exact: true }).first().scrollIntoViewIfNeeded();
        await shoot(`ui-buttons-${String(width)}`, { fullPage: false });
      }
    }
  });
}
