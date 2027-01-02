import { moves, recordAnimations, started } from "./support/animations";
import { expect, test } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P5-03 install flows (PRODUCT §18, journey 13; plan docs/plans/p5-03.md). Chrome's install prompt can't be opened by
 * a test, so `beforeinstallprompt` is simulated, always before the page hydrates (the hard case). The rules
 * themselves (modes, the 14 days, storage refused) are unit-tested in src/lib/install-mode.test.ts and
 * src/features/install/store.test.ts.
 */
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const DAY = 24 * 60 * 60 * 1000;

type Probe = { prompts: number; offeredWhile: string; answer: (outcome: string) => void };
const probe = <T>(page: Page, read: (p: Probe) => T): Promise<T> =>
  page.evaluate(
    `(${read.toString()})(window.__installProbe)`, // the probe lives in the page
  );

/** Every page load offers the browser's install prompt once, as soon as <body> exists: long before hydration. */
async function offersInstall(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const p: Probe = { prompts: 0, offeredWhile: "", answer: () => undefined };
    (window as unknown as { __installProbe: Probe }).__installProbe = p;
    const seen = new MutationObserver(() => {
      if (!(document.body as HTMLElement | null)) return;
      seen.disconnect();
      p.offeredWhile = document.readyState;
      const userChoice = new Promise((done) => {
        p.answer = (outcome) => {
          done({ outcome });
        };
      });
      const prompt = (): Promise<void> => {
        p.prompts += 1;
        return Promise.resolve();
      };
      const offer = new Event("beforeinstallprompt", { cancelable: true });
      window.dispatchEvent(Object.assign(offer, { prompt, userChoice }));
    });
    seen.observe(document, { childList: true, subtree: true });
  });
}

/** The chip of the shell that shows at this width (the header's below 768px, the rail's from there). */
const chip = (page: Page): Locator => page.getByTestId("install-chip").filter({ visible: true });

/** React owns the shell and the page is quiet, so "no chip" is the flow's answer and not a page still loading. */
async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const header = document.querySelector('[data-portal="customer"] header');
    return !!header && Object.keys(header).some((k) => k.startsWith("__reactProps"));
  });
  await page.waitForLoadState("networkidle");
}

/** The chip is gone although the browser still offers (Me's row proves the offer arrived). */
async function dismissedButOffered(page: Page): Promise<void> {
  await page.goto("/me");
  await hydrated(page);
  await expect(page.getByTestId("me-install")).toBeVisible();
  await expect(chip(page)).toHaveCount(0);
}

test("[J13][P5-03] Chromium: the chip opens the browser's prompt once; accepted, it is gone for good", async ({
  page,
  signInAs,
}) => {
  await offersInstall(page);
  await signInAs("customer");
  await page.goto("/wallet");
  await expect(chip(page)).toHaveAttribute("data-mode", "prompt");
  expect(await probe(page, (p) => p.offeredWhile)).toBe("loading");
  // Keyboard, then a second tap while the prompt is open.
  await chip(page).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => probe(page, (p) => p.prompts)).toBe(1);
  await chip(page).click();
  await expect(chip(page)).toBeVisible();
  expect(await probe(page, (p) => p.prompts)).toBe(1);
  await probe(page, (p) => {
    p.answer("accepted");
  });
  await expect(chip(page)).toHaveCount(0);
  await dismissedButOffered(page);
});

test("[J13][P5-03] installed from the browser's own menu: the chip goes and stays gone", async ({
  page,
}) => {
  await offersInstall(page);
  await page.goto("/offers");
  await expect(chip(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(chip(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("moz:install"))).toBe("installed");
});

test("[J13][P5-03] declined: the chip goes, Me's Install app still works", async ({
  page,
  signInAs,
}) => {
  await offersInstall(page);
  await signInAs("customer");
  await page.goto("/wallet");
  await chip(page).click();
  await probe(page, (p) => {
    p.answer("dismissed");
  });
  await expect(chip(page)).toHaveCount(0);
  await dismissedButOffered(page);

  await page.getByTestId("me-install").click();
  await expect.poll(() => probe(page, (p) => p.prompts)).toBe(1);
});

test("[J13][P5-03] a dismissal lasts 14 days on this device: day 13 hidden, day 14 shown", async ({
  page,
  signInAs,
}) => {
  await offersInstall(page);
  await signInAs("customer");
  await page.goto("/me");
  // KI-52: a goto cancels what the page still fetches, and the `after-hydration` chunk is asked for as it hydrates.
  const settled = async (): Promise<void> => {
    await hydrated(page);
    await page.waitForLoadState("networkidle");
  };
  await settled();
  const declined = (daysAgo: number): Promise<void> =>
    page.evaluate((ms) => {
      localStorage.setItem("moz:install", `dismissed:${String(Date.now() - ms)}`);
    }, daysAgo * DAY);
  await declined(13);
  await dismissedButOffered(page);
  await settled();
  await declined(14);
  await page.goto("/me");
  await expect(chip(page)).toBeVisible();
});

test("[J13][P5-03] hidden in the installed app", async ({ page, signInAs }) => {
  await offersInstall(page);
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      query === "(display-mode: standalone)" ? real("all") : real(query);
  });
  await signInAs("customer");
  await page.goto("/me");
  await expect(page.getByTestId("me-privacy")).toBeVisible();
  await hydrated(page);
  await expect(chip(page)).toHaveCount(0);
  await expect(page.getByTestId("me-install")).toHaveCount(0);
});

test("[J13][P5-03][P5-04] hidden inside our Android app, on every page of the session; a link from another app keeps it", async ({
  page,
}) => {
  await offersInstall(page);
  // The app's launch page only: the pages after it have an ordinary referrer.
  await page.addInitScript(() => {
    const app = {
      "/sign-in": "android-app://com.mozrewards.app/",
      "/help": "android-app://com.google.android.gm/",
    }[window.location.pathname];
    if (app) Object.defineProperty(document, "referrer", { get: () => app });
  });
  await page.goto("/help");
  await page.goto("/offers");
  await expect(chip(page)).toBeVisible();
  await page.goto("/sign-in");
  await page.goto("/offers");
  await hydrated(page);
  expect(await page.evaluate(() => document.referrer)).not.toContain("android-app");
  await expect(chip(page)).toHaveCount(0);
});

test.describe("no way to install", () => {
  test.use({ userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0" });
  test("[J13][P5-03] a browser that offers neither path shows no chip and no row", async ({
    page,
    signInAs,
  }) => {
    await signInAs("customer");
    await page.goto("/me");
    await expect(page.getByTestId("me-privacy")).toBeVisible();
    await hydrated(page);
    await expect(chip(page)).toHaveCount(0);
    await expect(page.getByTestId("me-install")).toHaveCount(0);
  });
});

for (const width of [320, 390, 1440]) {
  test.describe(`at ${String(width)}`, () => {
    // One pixel per pixel at 1440: a phone project's own density makes a desktop page's shots take 5 s each.
    test.use({
      viewport: { width, height: width === 320 ? 640 : 844 },
      ...(width === 1440 ? { deviceScaleFactor: 1 } : {}),
    });

    /** At least 44×44, inside the screen, over nothing of the page or the dock, and clear of its neighbours. */
    async function fits(page: Page): Promise<void> {
      await expect(chip(page)).toHaveAccessibleName("Install app");
      const result = await chip(page).evaluate((el) => {
        const box = (e: Element | null): DOMRect | null => e?.getBoundingClientRect() ?? null;
        const c = el.getBoundingClientRect();
        const hits = (o: DOMRect | null): boolean =>
          !!o &&
          o.width > 0 &&
          c.left < o.right - 0.5 &&
          c.right > o.left + 0.5 &&
          c.top < o.bottom - 0.5 &&
          c.bottom > o.top + 0.5;
        const rail = el.closest(".rail");
        const shell = rail ?? el.closest("header");
        const neighbours = [...(shell?.querySelectorAll("a, button") ?? [])].filter(
          (n) => n !== el && n.checkVisibility(),
        );
        return {
          width: c.width,
          height: c.height,
          // The rail is clipped to its 72px while closed; the page starts beside it.
          onPage: !rail && hits(box(document.getElementById("main"))),
          onDock: hits(box(document.querySelector('[data-portal-nav="bottom"]'))),
          onNeighbour: neighbours.filter((n) => hits(box(n))).map((n) => n.textContent),
          inside: c.left >= 0 && c.right <= window.innerWidth && c.bottom <= window.innerHeight,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(result.width).toBeGreaterThanOrEqual(44);
      expect(result.height).toBeGreaterThanOrEqual(44);
      expect(result).toMatchObject({
        onPage: false,
        onDock: false,
        onNeighbour: [],
        inside: true,
        sideways: 0,
      });
    }

    test(`[J13][P5-03] the chip fits beside a visitor's Sign in at ${String(width)}`, async ({
      page,
      shoot,
    }) => {
      await offersInstall(page);
      await page.goto("/offers");
      await hydrated(page);
      await fits(page);
      await shoot(`install-chip-visitor-${String(width)}`, { fullPage: false });
    });

    test(`[J13][P5-03] the chip fits beside the bell and the role switcher at ${String(width)}`, async ({
      page,
      signInAs,
      shoot,
    }) => {
      await offersInstall(page);
      await signInAs("owner", { profile: true });
      await page.goto("/me");
      await hydrated(page);
      await expect(page.getByTestId("me-install")).toBeVisible();
      await fits(page);
      await shoot(`install-chip-me-${String(width)}`, { fullPage: false });
      await page.getByTestId("me-install").scrollIntoViewIfNeeded();
      await shoot(`install-row-me-${String(width)}`, { fullPage: false });
    });

    test.describe("iPhone Safari", () => {
      test.use({ userAgent: IPHONE });
      test(`[J13][P5-03] iPhone: the chip opens the guide at ${String(width)}; Not now puts it away`, async ({
        page,
        signInAs,
        shoot,
      }) => {
        await recordAnimations(page);
        await signInAs("customer");
        await page.goto("/wallet");
        await expect(chip(page)).toHaveAttribute("data-mode", "ios-guide");
        await fits(page);
        await chip(page).click();
        const guide = page.getByRole("dialog", { name: "Add Moz Rewards to your home screen" });
        await expect(guide).toBeVisible();
        for (const text of ["Share", "Add to Home Screen", "Open as Web App"])
          await expect(guide.getByText(text, { exact: true })).toBeVisible();

        // Expressive tier (DESIGN §7.1): the rows 70 ms apart, each rising 12px as it fades in; the pictures after, in turn.
        await expect
          .poll(async () => (await started(page, ".install-step")).length)
          .toBeGreaterThanOrEqual(4);
        const steps = await started(page, ".install-step");
        expect(steps.map((a) => [a.name, a.timing.duration, Math.round(a.timing.delay)])).toEqual(
          [0, 70, 140, 210].map((at) => ["install-step", 380, at]),
        );
        for (const a of steps) {
          expect(a.keyframes[0]).toMatchObject({ opacity: "0", transform: "translateY(12px)" });
          expect(a.timing).toMatchObject({ iterations: 1, fill: "backwards" });
        }
        const [knob] = await started(page, ".install-switch-knob");
        expect(knob?.timing).toMatchObject({ duration: 380, iterations: 1 });
        expect(knob?.timing.delay).toBeCloseTo(1140);
        await restingPictures(page);
        await shoot(`install-guide-${String(width)}`, { fullPage: false });

        // Closing it keeps the chip; "Not now" is a dismissal.
        await guide.getByRole("button", { name: "Got it" }).click();
        await expect(guide).toHaveCount(0);
        await chip(page).click();
        await guide.getByRole("button", { name: "Not now" }).click();
        await expect(guide).toHaveCount(0);
        await expect(chip(page)).toHaveCount(0);
      });
    });
  });
}

/** The guide as it ends: every step in place, the switch on. Waits for the animations' own end, not for frames. */
async function restingPictures(page: Page): Promise<void> {
  const steps = page.getByTestId("install-ios-steps");
  await steps.evaluate((el) => {
    for (const a of el.getAnimations({ subtree: true })) a.finish();
  });
  for (const step of await steps.locator(".install-step").all())
    await expect(step).toHaveCSS("opacity", "1");
  await expect(steps.locator(".install-switch-knob")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, 16, 0)",
  );
  await expect(steps.locator(".install-switch-on")).toHaveCSS("opacity", "1");
}

test.describe("iPhone Safari", () => {
  test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 } });

  test("[J13][P5-03] reduced motion: the guide is simply there, finished", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await recordAnimations(page);
    await page.goto("/offers");
    await chip(page).click();
    await expect(page.getByTestId("install-ios-steps")).toBeVisible();
    // The chip's press still shows, as a dim (DESIGN §7): a transition, and nothing that moves.
    for (const part of [".install-step", ".install-step *", ".install-chip"])
      expect(
        (await started(page, part)).filter((a) => a.source === "css-animation" || moves(a)),
        part,
      ).toEqual([]);
    await restingPictures(page);
  });

  test("[J13][P5-03] Me's Install app opens the guide while the chip is dismissed", async ({
    page,
    signInAs,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("moz:install", `dismissed:${String(Date.now())}`);
    });
    await signInAs("customer");
    await dismissedButOffered(page);
    await page.getByTestId("me-install").click();
    await expect(page.getByTestId("install-ios-steps")).toBeVisible();
  });

  test("[J13][P5-03] the guide stays open and whole when the phone is turned", async ({
    page,
    shoot,
  }) => {
    await page.goto("/offers");
    await chip(page).click();
    const guide = page.getByRole("dialog", { name: "Add Moz Rewards to your home screen" });
    await expect(guide).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(guide).toBeVisible();
    await restingPictures(page);
    const last = guide.locator(".install-step").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.9 });
    await expect(guide.getByRole("button", { name: "Not now" })).toBeInViewport({ ratio: 1 });
    await shoot("install-guide-landscape", { fullPage: false });
    await page.keyboard.press("Escape");
    await expect(guide).toHaveCount(0);
  });
});

test.describe("iPhone, another browser", () => {
  test.use({ userAgent: IPHONE.replace("Version/18.1", "CriOS/131.0") });
  test("[J13][P5-03] iPhone browsers that aren't Safari show no chip", async ({ page }) => {
    await page.goto("/offers");
    await hydrated(page);
    await expect(chip(page)).toHaveCount(0);
  });
});
