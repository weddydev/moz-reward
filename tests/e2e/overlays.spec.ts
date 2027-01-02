import AxeBuilder from "@axe-core/playwright";
import { AXE_TAGS, expect, test } from "./support/test";
import {
  CLOSE_VELOCITY,
  releaseVelocity,
  type DragSample,
} from "../../src/components/ui/sheet-gesture";
import type { Locator, Page } from "@playwright/test";

/**
 * Overlays on /dev/ui (P0-09 step C: AC 2, 3, 11). Mouse drags run in every project (touch projects too:
 * the grip takes any pointer type); the touch-only paths are in "bottom sheet touch paths".
 */
const trigger = (page: Page, demo: string): Locator =>
  page.locator(`[data-overlay-trigger="${demo}"]`);
const topDialog = (page: Page): Locator => page.locator("dialog[open]").last();
const panelOf = (page: Page): Locator => topDialog(page).locator('[data-part="panel"]');

async function open(page: Page, demo: string): Promise<void> {
  await trigger(page, demo).click();
  await expect(topDialog(page)).toHaveAttribute("data-state", "open");
  // Let the enter transition finish before measuring.
  await page.waitForFunction(() =>
    [...document.querySelectorAll("dialog[open] *")].every((el) =>
      el.getAnimations().every(
        (a) =>
          a.playState !== "running" ||
          // Idle loops (PD-04: the orbit button's light) and scroll-driven animations never "finish".
          a.effect?.getTiming().iterations === Infinity ||
          a.timeline !== document.timeline,
      ),
    ),
  );
}

const activeInsideTopDialog = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const dialogs = document.querySelectorAll("dialog[open]");
    const top = dialogs[dialogs.length - 1];
    return !!top && top.contains(document.activeElement);
  });

async function serious(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test.describe("[P0-09] overlays", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dev/ui");
    // Triggers are disabled until hydration. Cold WebKit on a Windows laptop, four workers in parallel, took
    // up to 12.6 s to hydrate /dev/ui (measured 12 Nov 2026): this waits for it, it doesn't time it.
    await expect(trigger(page, "modal")).toBeEnabled({ timeout: 20_000 });
  });

  for (const demo of ["modal", "panel", "sheet"] as const) {
    test(`[P0-09] ${demo}: focus moves in, Tab cycles inside, Esc closes, focus returns`, async ({
      page,
      browserName,
      isMobile,
    }) => {
      test.skip(isMobile, "keyboard: desktop projects");
      await trigger(page, demo).focus();
      await page.keyboard.press("Enter");
      await expect(topDialog(page)).toHaveAttribute("data-state", "open");
      await expect(panelOf(page)).toBeFocused();
      // More Tabs than there are controls: focus never leaves the dialog, either direction.
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Tab");
        expect(await activeInsideTopDialog(page), `Tab ${String(i + 1)} (${browserName})`).toBe(
          true,
        );
      }
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Shift+Tab");
        expect(await activeInsideTopDialog(page), `Shift+Tab ${String(i + 1)}`).toBe(true);
      }
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog")).toHaveCount(0);
      await expect(trigger(page, demo)).toBeFocused();
    });

    test(`[P0-09] ${demo}: page behind is inert and locked; axe clean while open`, async ({
      page,
    }) => {
      const box = await trigger(page, "modal").boundingBox();
      await open(page, demo);
      // A point over the page's own trigger hits the overlay (backdrop or panel), not the page.
      const hit = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest("dialog") !== null,
        { x: (box?.x ?? 0) + 4, y: (box?.y ?? 0) + 4 },
      );
      expect(hit).toBe(true);
      expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("hidden");
      expect(await serious(page)).toEqual([]);
      // Backdrop tap closes (top-left corner is backdrop for every kind at every width).
      await page.mouse.click(2, 2);
      await expect(page.locator("dialog")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("");
    });
  }

  for (const demo of ["modal", "panel", "sheet"] as const) {
    test(`[P0-09] ${demo}: a double-click on its trigger opens it once and it stays open`, async ({
      page,
    }) => {
      // The second click of a double-click lands on the backdrop that has just appeared under the pointer.
      await trigger(page, demo).dblclick();
      await expect(topDialog(page)).toHaveAttribute("data-state", "open");
      await page.waitForTimeout(500); // past any close the second click could have started
      await expect(page.locator("dialog")).toHaveCount(1);
      await expect(topDialog(page)).toHaveAttribute("data-state", "open");
      // A deliberate tap on the backdrop afterwards still closes it.
      await page.mouse.click(2, 2);
      await expect(page.locator("dialog")).toHaveCount(0);
    });
  }

  test("[P0-09] stacked: Esc closes the top one only, then the first", async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "keyboard: desktop projects");
    await open(page, "stacked");
    await page.getByRole("button", { name: "Open another on top" }).click();
    await expect(page.locator("dialog[open]")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Open another on top" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("");
  });

  test("[P0-09] text-only and tall modals: dialog takes focus; tall content scrolls inside, close stays reachable", async ({
    page,
  }) => {
    await open(page, "text");
    await expect(panelOf(page)).toBeFocused();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);

    await open(page, "tall");
    const body = topDialog(page).locator('[data-part="body"]');
    const sizes = await body.evaluate((el) => ({
      scroll: el.scrollHeight,
      client: el.clientHeight,
    }));
    expect(sizes.scroll).toBeGreaterThan(sizes.client);
    const panel = await panelOf(page).boundingBox();
    const viewport = page.viewportSize();
    expect(
      (panel?.y ?? -1) >= 0 && (panel?.y ?? 0) + (panel?.height ?? 0) <= (viewport?.height ?? 0),
    ).toBe(true);
    await expect(page.getByRole("button", { name: "Close" })).toBeInViewport();
  });

  test("[P0-09] toast open: axe clean", async ({ page }) => {
    const region = page.getByRole("region", { name: "Notifications" });
    // An error is announced through the assertive alert region (the sr-only copy), which is cleared again after
    // a second. Record what it says from before the click instead of polling the transient copy: a frame-starved
    // Linux WebKit can poll past that second (CI 47758420186, KNOWN_ISSUES KI-335).
    await page.evaluate(() => {
      const w = window as unknown as { __alerts: string[] };
      w.__alerts = [];
      new MutationObserver(() => {
        const text = document.querySelector(".sr-only[role='alert']")?.textContent ?? "";
        if (text !== "" && w.__alerts.at(-1) !== text) w.__alerts.push(text);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.getByRole("button", { name: "Error toast" }).click();
    await expect(region.getByRole("listitem")).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __alerts: string[] }).__alerts))
      .toContain("Something went wrong — please try again.");
    // Hold it open: focus inside a toast pauses its 4 s auto-dismiss, which otherwise can fire during a slow
    // Linux WebKit scan (this one or the end-of-test guard's) and measure the message mid-fade (CI 43206412851).
    await region.getByRole("button", { name: "Dismiss" }).focus();
    // Scan once the toast has finished entering: mid-fade its text is measured at partial opacity.
    await page.waitForFunction(() =>
      document.getAnimations().every(
        (a) =>
          a.timeline !== document.timeline || // scroll-driven (the Tile's rise) never "finishes"
          a.playState !== "running" ||
          a.effect?.getTiming().iterations === Infinity,
      ),
    );
    // The toast itself is scanned here: the guard's closing scan leaves `.m-toast` out (FOLLOWUPS 83).
    expect(await serious(page)).toEqual([]);
    // End on a settled page: dismiss it and wait for it to go before the guard's scan.
    await region.getByRole("button", { name: "Dismiss" }).click();
    await expect(region.getByRole("listitem")).toHaveCount(0);
  });

  test("[P5-14] a toast raised while a dialog is open is drawn above it", async ({ page }) => {
    test.setTimeout(60_000); // the guard's closing scan of the gallery alone can take 23 s (KI-405)
    // A dialog and the click that raises the toast, as a form in a dialog does (the page's own buttons are inert).
    await page.evaluate(() => {
      const dialog = document.createElement("dialog");
      dialog.setAttribute("aria-label", "Cover");
      dialog.style.cssText = "width:100vw;height:100vh;max-width:none;max-height:none";
      document.body.append(dialog);
      dialog.showModal();
      const raise = [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === "Error toast",
      );
      raise?.click();
    });
    const stack = page.locator('section[aria-label="Notifications"]');
    await expect(stack.locator(".m-toast")).toHaveCount(1);
    expect(await stack.evaluate((el) => el.matches(":popover-open"))).toBe(true);
    await page.evaluate(() => {
      document.querySelector('dialog[aria-label="Cover"]')?.remove();
    });
    // Gone again: the stack is back in its own place.
    await expect(stack.locator(".m-toast")).toHaveCount(0);
    await expect(stack).not.toHaveAttribute("popover");
  });

  test("[P5-14] under a toast above it, a dialog still speaks, takes clicks and closes with Escape", async ({
    page,
  }) => {
    await open(page, "modal");
    // What is said goes through a region added inside the dialog for a moment (lib/announce).
    await page.evaluate(() => {
      const w = window as unknown as { __said: string[] };
      w.__said = [];
      new MutationObserver((records) => {
        for (const n of records.flatMap((m) => [...m.addedNodes]))
          if (n.nodeName === "MOZ-SAY") w.__said.push(n.parentElement?.nodeName ?? "");
      }).observe(document.body, { subtree: true, childList: true });
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent.trim() === "Error toast")
        ?.click();
    });
    const stack = page.locator('section[aria-label="Notifications"]');
    await expect(stack.locator(".m-toast")).toHaveCount(1);
    expect(await stack.evaluate((el) => el.matches(":popover-open"))).toBe(true);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __said: string[] }).__said))
      .toEqual(["DIALOG"]);
    // A real press at the field's own place: it lands in the dialog, and the toast took no focus.
    const field = topDialog(page).getByLabel("Reward name");
    await field.click();
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  });

  test("[P5-14] an error above a sheet or a side panel leaves the button to try again in sight", async ({
    page,
  }) => {
    for (const [demo, button] of [
      ["sheet", "Done"],
      ["panel", "Approve 80 gold"],
    ] as const) {
      await open(page, demo);
      await page.evaluate(() => {
        [...document.querySelectorAll("button")]
          .find((b) => b.textContent.trim() === "Error toast")
          ?.click();
      });
      const toast = page.locator('section[aria-label="Notifications"] .m-toast');
      await expect(toast).toHaveCount(1);
      const covered = await topDialog(page)
        .getByRole("button", { name: button })
        .evaluate((el) => {
          const b = el.getBoundingClientRect();
          const t = document.querySelector(".m-toast")?.getBoundingClientRect();
          if (!t) throw new Error("no toast");
          return t.top < b.bottom && t.bottom > b.top && t.left < b.right && t.right > b.left;
        });
      expect(covered, `${demo}: ${button} is covered`).toBe(false);
      await expect(toast).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await expect(toast).toHaveCount(0, { timeout: 10_000 });
    }
  });

  test("[P5-14] on a phone an error above a full-height sheet or panel leaves its heading and Close in sight", async ({
    page,
  }) => {
    // Short enough that the demo sheet fills its full height, as a long form does on a real phone.
    await page.setViewportSize({ width: 390, height: 480 });
    for (const demo of ["sheet", "panel"] as const) {
      await open(page, demo);
      await page.evaluate(() => {
        [...document.querySelectorAll("button")]
          .find((b) => b.textContent.trim() === "Error toast")
          ?.click();
      });
      const toast = page.locator('section[aria-label="Notifications"] .m-toast');
      await expect(toast).toHaveCount(1);
      const covered = await topDialog(page).evaluate((dialog) => {
        const t = document.querySelector(".m-toasts")?.getBoundingClientRect();
        if (!t) throw new Error("no toast");
        return ["h2", 'button[aria-label="Close"]'].filter((part) => {
          const b = dialog.querySelector(part)?.getBoundingClientRect();
          if (!b) throw new Error(`no ${part}`);
          return t.top < b.bottom && t.bottom > b.top && t.left < b.right && t.right > b.left;
        });
      });
      expect(covered, `${demo}: covered by the toast`).toEqual([]);
      await expect(toast).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await expect(toast).toHaveCount(0, { timeout: 10_000 });
    }
  });

  test("[P0-09] motion: transform + opacity only, ≤ 300ms; reduced motion only fades", async ({
    page,
  }) => {
    // C-40 / KI-326: one transition is counted by its `transitionrun` (fired once, when the browser creates it),
    // never by `transitionstart`. Chromium moves a composited transition's start time when the compositor
    // starts it, so a transition already reported as started drops back to its before phase and starts again:
    // `transitionend` (elapsed 0) then a second `transitionstart`, with no new `transitionrun` (5 Dec 2026,
    // pixel7, 3 in 35 local runs; CI 43206412851). A failure prints the panel's events since it opened.
    // Nine open/close rounds, each waiting for real transitions: ~24 s alone on Linux WebKit, where every
    // dialog's first frame is late (measured 12 Nov 2026), and past the default 30 s beside another worker.
    test.setTimeout(90_000);
    // A close is checked on the transitions the panel holds when it turns "closing", not on its events (KI-327):
    // with no frame drawn (Linux WebKit, KI-10) the Overlay's exit guard removes the dialog 750 ms past the exit's
    // end, and a `transitionrun` still queued for the next frame then goes to a detached panel, never to the
    // document's listener (CI 47566961125, iphone14: the reduced-motion panel's close listed nothing; same as
    // KI-221, found on main).
    type Rec = {
      __started: string[];
      __closing: string[];
      __log?: string[];
      __ended: boolean;
      __rec?: boolean;
    };
    /** Records which properties get a new transition on an overlay panel from now on (+ every event, for a failure). */
    const record = (): Promise<void> =>
      page.evaluate(() => {
        const w = window as unknown as Rec;
        w.__started = [];
        w.__closing = [];
        // The log runs across rounds, so a failure on a close also shows how that panel opened.
        w.__log = [...(w.__log ?? []).slice(-24), "-- record"];
        w.__ended = false;
        if (w.__rec) return;
        w.__rec = true;
        // The Overlay's commit of "closing" sets the exit's styles and reads its transitions in a layout effect;
        // this runs right after (a microtask), before any frame, so it sees every transition the close created.
        new MutationObserver((records) => {
          for (const r of records) {
            const dialog = r.target as HTMLElement;
            if (dialog.tagName !== "DIALOG" || dialog.dataset.state !== "closing") continue;
            const panel = dialog.querySelector(".overlay-panel");
            const props = (panel?.getAnimations() ?? []).flatMap((a) =>
              a instanceof CSSTransition ? [a.transitionProperty] : [],
            );
            w.__closing.push(...props);
            w.__log?.push(
              `closing ${dialog.dataset.kind ?? "?"} holds [${props.join(", ")}] at ${String(Math.round(performance.now()))}ms`,
            );
          }
        }).observe(document.documentElement, {
          subtree: true,
          attributes: true,
          attributeFilter: ["data-state"],
        });
        const onPanel = (e: Event): boolean =>
          (e.target as Element).classList.contains("overlay-panel");
        for (const type of [
          "transitionrun",
          "transitionstart",
          "transitionend",
          "transitioncancel",
        ])
          document.addEventListener(
            type,
            (e) => {
              if (!onPanel(e)) return;
              const t = e as TransitionEvent;
              const dialog = (t.target as Element).closest("dialog");
              w.__log?.push(
                `${type} ${t.propertyName} ${dialog?.dataset.kind ?? "?"}/${dialog?.dataset.state ?? "?"} ` +
                  `at ${String(Math.round(performance.now()))}ms elapsed ${String(t.elapsedTime)}s`,
              );
              if (type === "transitionrun") w.__started.push(t.propertyName);
              if (type === "transitionend" || type === "transitioncancel") w.__ended = true;
            },
            true,
          );
      });
    const started = (): Promise<string[]> =>
      page.evaluate(() => (window as unknown as Rec).__started);
    /** The panel's transitions the moment its dialog turned `closing` (frame-independent, KI-221, KI-327). */
    const closing = (): Promise<string[]> =>
      page.evaluate(() => (window as unknown as Rec).__closing);
    const events = (): Promise<string> =>
      page.evaluate(
        () => `panel transition events:\n${((window as unknown as Rec).__log ?? []).join("\n")}`,
      );
    // Wait for the panel's transition to end, not for a fixed time: Linux WebKit paints the first frame of a
    // just-opened dialog late (measured 12 Nov 2026: `transitionstart` 390–1380 ms after `transitionrun`,
    // CI 43181605309), so a 400 ms wait read the list before the event had fired.
    // Ended = an end/cancel event came AND no transition on the panel is still running (the early `transitionend`
    // of KI-326 comes while its transition still runs), so nothing of this round leaks into the next one's list.
    const settle = async (): Promise<void> => {
      // 15 s, the KI-10 end-state limit (Linux WebKit can draw no frame for seconds after a load; a cold load held
      // an open's transitionend past 5 s, spec-repeat 47742244049, KI-221): a panel that pops with no transition
      // still fails here, naming the cause, not as a test timeout.
      await page.waitForFunction(
        () =>
          (window as unknown as { __ended: boolean }).__ended &&
          [...document.querySelectorAll(".overlay-panel")].every((p) =>
            p.getAnimations().every((a) => a.playState !== "running"),
          ),
        undefined,
        { timeout: 15_000 },
      );
    };

    // Full motion: SidePanel and BottomSheet slide while staying opaque (no opacity transition).
    for (const demo of ["panel", "sheet"] as const) {
      await record();
      await trigger(page, demo).click();
      await settle();
      expect(await started(), await events()).toEqual(["transform"]);
      await record();
      await page.getByRole("button", { name: "Close" }).click();
      await expect(page.locator("dialog")).toHaveCount(0);
      expect(await closing(), await events()).toEqual(["transform"]);
    }

    for (const demo of ["modal", "panel", "sheet"] as const) {
      await open(page, demo);
      const t = await panelOf(page).evaluate((el) => {
        const cs = getComputedStyle(el);
        return { props: cs.transitionProperty, durations: cs.transitionDuration };
      });
      expect(t.props).toBe("transform, opacity");
      for (const d of t.durations.split(","))
        expect(Number.parseFloat(d) * 1000).toBeLessThanOrEqual(300);
      await page.keyboard.press("Escape").catch(() => undefined);
      await page
        .getByRole("button", { name: "Close" })
        .click({ timeout: 1000 })
        .catch(() => undefined);
      await expect(page.locator("dialog")).toHaveCount(0);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const demo of ["modal", "panel", "sheet"] as const) {
      // Reduced motion: every overlay fades in and out (never pops), and nothing moves.
      await record();
      await trigger(page, demo).click();
      await settle();
      expect(await started(), `${demo} opens with a fade; ${await events()}`).toEqual(["opacity"]);
      await record();
      await page.getByRole("button", { name: "Close" }).click();
      await expect(page.locator("dialog")).toHaveCount(0);
      expect(await closing(), `${demo} closes with a fade; ${await events()}`).toEqual(["opacity"]);
      await trigger(page, demo).click();
      // While entering: no transform anywhere on the panel, only an opacity fade.
      const enter = await panelOf(page).evaluate((el) => ({
        transform: getComputedStyle(el).transform,
        animated: el.getAnimations().map((a) => (a as CSSTransition).transitionProperty),
      }));
      expect(enter.transform === "none" || enter.transform === "matrix(1, 0, 0, 1, 0, 0)").toBe(
        true,
      );
      expect(enter.animated.filter((p) => p !== "opacity")).toEqual([]);
      await page.getByRole("button", { name: "Close" }).click();
      await expect(page.locator("dialog")).toHaveCount(0);
    }
  });
});

test.describe("[P0-09] bottom sheet drag", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dev/ui");
    await expect(trigger(page, "sheet")).toBeEnabled();
  });

  /** Drags the grip from its handle by `dy` px over `steps` moves spaced `stepMs` apart. */
  async function drag(page: Page, dy: number, steps: number, stepMs: number): Promise<void> {
    const grip = await topDialog(page).locator('[data-part="grip"]').boundingBox();
    if (!grip) throw new Error("no grip");
    const x = grip.x + grip.width / 2;
    const y = grip.y + 8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x, y + (dy * i) / steps);
      if (stepMs > 0) await page.waitForTimeout(stepMs);
    }
    await page.mouse.up();
  }
  const sheetHeight = async (page: Page): Promise<number> =>
    (await panelOf(page).boundingBox())?.height ?? 0;

  test("[P0-09] a short slow drag springs back; past 25% closes", async ({ page }) => {
    await open(page, "sheet");
    const h = await sheetHeight(page);
    await drag(page, h * 0.12, 6, 60);
    await expect(topDialog(page)).toHaveAttribute("data-state", "open");
    await expect
      .poll(() => panelOf(page).evaluate((el) => getComputedStyle(el).transform))
      .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
    await drag(page, h * 0.4, 8, 60);
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(trigger(page, "sheet")).toBeFocused();
  });

  test("[P0-09] a fast short flick closes", async ({ page }) => {
    await open(page, "sheet");
    const h = await sheetHeight(page);
    // The sheet judges a flick by the release velocity it measures from the pointer events' own timestamps, so
    // on a loaded machine the same three quick steps can arrive spread out and read as a slow drag (C-76 runs).
    // Bounded by attempts and pointer steps, not wall-clock time: the page's own samples say what it saw; a
    // flick it measured as slow must spring back (that is the rule too), one it measured as fast must close.
    await page.evaluate(() => {
      const w = window as unknown as { __flick: { y: number; t: number }[] };
      w.__flick = [];
      const grip = document.querySelector('dialog [data-part="grip"]');
      for (const type of ["pointerdown", "pointermove"])
        grip?.addEventListener(type, (e) => {
          const p = e as PointerEvent;
          if (type === "pointerdown") w.__flick = [];
          w.__flick.push({ y: p.clientY, t: p.timeStamp });
        });
    });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await drag(page, Math.min(60, h * 0.2), 3, 0);
      const samples = await page.evaluate(
        () => (window as unknown as { __flick: DragSample[] }).__flick,
      );
      expect(samples.length).toBeGreaterThanOrEqual(2);
      if (releaseVelocity(samples) > CLOSE_VELOCITY) {
        await expect(page.locator("dialog")).toHaveCount(0);
        return;
      }
      await expect(topDialog(page)).toHaveAttribute("data-state", "open");
      await expect
        .poll(() => panelOf(page).evaluate((el) => getComputedStyle(el).transform))
        .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
    }
    throw new Error(
      "3 flicks in a row arrived too slowly to measure as a flick: the machine is overloaded",
    );
  });

  test("[P0-09] wheel at the sheet's scroll end leaves the page where it was", async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "wheel: desktop projects (touch scroll: the touch-path tests below)");
    // Opening scrolls the trigger into view first; measure once the sheet is open.
    await open(page, "sheet-long");
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    const list = topDialog(page).locator('[data-part="body"]');
    await list.hover();
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 800);
    await expect.poll(() => list.evaluate((el) => el.scrollTop > 0)).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });
});

/**
 * AC 11 touch paths, with real touch input (CDP) on the Chromium touch project. WebKit has no touch-drag API
 * in Playwright: the sheet's mouse drags above run there, and the real-iPhone feel is a human check.
 */
test.describe("[P0-09] bottom sheet touch paths", () => {
  test.beforeEach(async ({ page, browserName, isMobile }) => {
    test.skip(browserName !== "chromium" || !isMobile, "CDP touch: the Chromium touch project");
    await page.goto("/dev/ui");
    await expect(trigger(page, "sheet-long")).toBeEnabled();
  });

  type Cdp = Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>>;
  async function touchDrag(cdp: Cdp, x: number, y0: number, y1: number, steps: number) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y: y0, id: 1 }],
    });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / steps, id: 1 }],
      });
      await new Promise((r) => setTimeout(r, 16));
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  const body = (page: Page) => topDialog(page).locator('[data-part="body"]');
  async function centre(loc: Locator): Promise<{ x: number; y: number }> {
    const b = await loc.boundingBox();
    if (!b) throw new Error("no box");
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }

  test("[P0-09] touch scroll at the sheet's scroll end leaves the page where it was, and after closing", async ({
    page,
  }) => {
    await open(page, "sheet-long");
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    await body(page).evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const cdp = await page.context().newCDPSession(page);
    const c = await centre(body(page));
    // Finger moves up = scroll further down, past the content's end.
    for (let i = 0; i < 3; i++) {
      await cdp.send("Input.synthesizeScrollGesture", {
        x: c.x,
        y: c.y,
        yDistance: -400,
        gestureSourceType: "touch",
        speed: 1200,
      });
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    await topDialog(page).getByRole("button", { name: "Close" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });

  test("[P0-09] pulling down on content at its top drags the sheet and closes it", async ({
    page,
  }) => {
    await open(page, "sheet-long");
    expect(await body(page).evaluate((el) => el.scrollTop)).toBe(0);
    const h = await panelOf(page).evaluate((el) => el.getBoundingClientRect().height);
    const c = await centre(body(page));
    const cdp = await page.context().newCDPSession(page);
    await touchDrag(cdp, c.x, c.y - 40, c.y - 40 + h * 0.45, 12);
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  test("[P0-09] a drag that starts on scrolled content scrolls the content, not the sheet", async ({
    page,
  }) => {
    await open(page, "sheet-long");
    await body(page).evaluate((el) => {
      el.scrollTop = 300;
    });
    const c = await centre(body(page));
    const cdp = await page.context().newCDPSession(page);
    await touchDrag(cdp, c.x, c.y - 60, c.y + 120, 12);
    await page.waitForTimeout(400);
    await expect(topDialog(page)).toHaveAttribute("data-state", "open");
    const after = await body(page).evaluate((el) => el.scrollTop);
    expect(after).toBeLessThan(300);
    await expect
      .poll(() => panelOf(page).evaluate((el) => getComputedStyle(el).transform))
      .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
  });
});

test.describe("[P0-09] overlay screenshots", () => {
  // One test per width and overlay. All three widths in one test ran past its time on Windows WebKit; all five
  // overlays in one did on Linux WebKit, at whichever step came last (4 of 5 at 1440, 2 Jan; KI-10).
  for (const width of [320, 390, 1440, 0] as const) {
    const label = width > 0 ? String(width) : "native";
    for (const demo of ["modal", "tall", "panel", "sheet", "sheet-long"] as const) {
      test(`[P0-09] overlay ${demo} open at ${width > 0 ? `${label}px` : "the touch project's own size"}`, async ({
        page,
        shoot,
        isMobile,
      }, testInfo) => {
        // chromium + webkit cover the three widths; the touch projects and desktop1440 shoot at their own size.
        const own = isMobile || testInfo.project.name === "desktop1440";
        test.skip(
          own !== (width === 0),
          own ? "shoots at its own size" : "covered by the 320/390/1440 tests",
        );
        // /dev/ui is the longest page: on Linux WebKit its load and the guard's axe scan take most of 30 s (KI-54/C-83).
        test.setTimeout(60_000);
        if (width > 0) await page.setViewportSize({ width, height: 800 });
        await page.goto("/dev/ui");
        await expect(trigger(page, "modal")).toBeEnabled();
        await open(page, demo);
        await shoot(`overlay-${demo}-${label}`, { fullPage: false });
        await topDialog(page).getByRole("button", { name: "Close" }).click();
        await expect(page.locator("dialog")).toHaveCount(0);
      });
    }
  }
});
