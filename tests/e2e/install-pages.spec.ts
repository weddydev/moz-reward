import AxeBuilder from "@axe-core/playwright";
import { AXE_TAGS, expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * DI-06 install pages (`/install`, `/install/shops`; plan docs/plans/DI-06.md) on the production build. Chrome's
 * prompt can't be opened by a test, so `beforeinstallprompt` is simulated before hydration (as in install.spec.ts);
 * platforms are emulated by user agent and display mode. The state rules are unit-tested in
 * src/features/install/page-state.test.ts, the manifests in src/lib/shop-manifest.test.ts.
 */
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_FIREFOX = "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME = IPHONE_SAFARI.replace("Version/18.1", "CriOS/131.0");
const DESKTOP_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

type Probe = { prompts: number; answer: (outcome: string) => void };
const probe = <T>(page: Page, read: (p: Probe) => T): Promise<T> =>
  page.evaluate(`(${read.toString()})(window.__installProbe)`);

/** The browser offers its install prompt once per load, as soon as <body> exists (before hydration). */
async function offersInstall(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const p: Probe = { prompts: 0, answer: () => undefined };
    (window as unknown as { __installProbe: Probe }).__installProbe = p;
    const seen = new MutationObserver(() => {
      if (!(document.body as HTMLElement | null)) return;
      seen.disconnect();
      const userChoice = new Promise((done) => {
        p.answer = (outcome) => {
          done({ outcome });
        };
      });
      const prompt = (): Promise<void> => {
        p.prompts += 1;
        return Promise.resolve();
      };
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
          prompt,
          userChoice,
        }),
      );
    });
    seen.observe(document, { childList: true, subtree: true });
  });
}

/** React owns the page and the platform has decided. */
async function settled(page: Page, state: string): Promise<void> {
  await expect(page.getByTestId("install-action")).toHaveAttribute("data-state", state);
}

async function noAxeViolations(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test.describe("Android Chrome", () => {
  test.use({ userAgent: ANDROID_CHROME });

  test("[DI-06] Install now opens the browser's prompt in one tap; a second tap does nothing; accepted → success", async ({
    page,
  }) => {
    await offersInstall(page);
    await page.goto("/install");
    await settled(page, "prompt");
    await noAxeViolations(page);
    const button = page.getByTestId("install-now");
    await expect(button).toHaveAccessibleName("Install now");
    await button.click();
    await expect.poll(() => probe(page, (p) => p.prompts)).toBe(1);
    await button.click();
    expect(await probe(page, (p) => p.prompts)).toBe(1);
    await probe(page, (p) => {
      p.answer("accepted");
    });
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await settled(page, "success");
    await expect(page.getByTestId("install-success")).toContainText("Moz Rewards is installed");
    await expect(page.getByTestId("install-open")).toHaveAttribute("href", "/wallet");
    await noAxeViolations(page);
  });

  test("[DI-06] cancelled: back to Install now, no error; the next tap shows the browser-menu steps", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await offersInstall(page);
    await page.goto("/install/shops");
    await settled(page, "prompt");
    await page.getByTestId("install-now").click();
    await probe(page, (p) => {
      p.answer("dismissed");
    });
    await settled(page, "menu");
    const button = page.getByTestId("install-now");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("install-menu-steps").getByRole("listitem")).toHaveCount(3);
    expect(await probe(page, (p) => p.prompts)).toBe(1);
    expect(errors).toEqual([]);
    await noAxeViolations(page);
  });
});

test.describe("Android, no prompt (Firefox, Samsung Internet)", () => {
  test.use({ userAgent: ANDROID_FIREFOX });
  test("[DI-06] Install now shows the browser-menu steps, never a dead tap", async ({ page }) => {
    await page.goto("/install");
    await settled(page, "menu");
    await page.getByTestId("install-now").click();
    await expect(page.getByTestId("install-menu-steps")).toBeVisible();
    await expect(page.getByTestId("install-menu-steps")).toContainText("Moz Rewards");
  });
});

test.describe("iPhone Safari", () => {
  test.use({ userAgent: IPHONE_SAFARI });
  test("[DI-06] Install now shows the Add to Home Screen guide inline: three steps", async ({
    page,
  }) => {
    await page.goto("/install/shops");
    await settled(page, "ios-guide");
    await page.getByTestId("install-now").click();
    const steps = page.getByTestId("install-page-ios-steps");
    await expect(steps.getByRole("listitem")).toHaveCount(3);
    await expect(steps).toContainText("Add to Home Screen");
    await expect(page.getByTestId("install-help")).toContainText(
      "Add Moz Shops to your home screen",
    );
    // The page's own guide, not the store's sheet (none on this page).
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await noAxeViolations(page);
  });

  test("[DI-06] opened as the installed app: Installed, Open your dashboard", async ({ page }) => {
    await page.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (query) =>
        query === "(display-mode: standalone)" ? real("all") : real(query);
    });
    await page.goto("/install/shops");
    await settled(page, "installed");
    await expect(page.getByTestId("install-installed")).toContainText("Installed");
    await expect(page.getByTestId("install-open")).toHaveAttribute("href", "/dashboard");
    await expect(page.getByTestId("install-open")).toHaveText("Open your dashboard");
    await noAxeViolations(page);
  });
});

test.describe("iPhone, another browser", () => {
  test.use({ userAgent: IPHONE_CHROME });
  test("[DI-06] Open this page in Safari to install, with Copy link", async ({ page }) => {
    await page.goto("/install");
    await settled(page, "ios-other");
    await expect(page.getByTestId("install-open-safari")).toContainText("Open this page in Safari");
    await expect(page.getByTestId("install-copy")).toHaveAccessibleName("Copy link");
    await noAxeViolations(page);
  });
});

test.describe("computer, no prompt", () => {
  test.use({ userAgent: DESKTOP_CHROME, hasTouch: false, isMobile: false });
  test("[DI-06] a QR of the page: Scan to install on your phone; the other page is linked", async ({
    page,
  }) => {
    await page.goto("/install");
    await settled(page, "desktop-qr");
    await expect(page.getByTestId("install-desktop")).toContainText(
      "Scan to install on your phone",
    );
    await expect(page.getByTestId("install-qr")).toHaveAttribute("role", "img");
    await expect(page.getByTestId("install-now")).toHaveCount(0);
    await expect(page.getByTestId("install-other")).toHaveAttribute("href", "/install/shops");
    // No Play listing configured (H-125): no Play link.
    await expect(page.getByTestId("install-play")).toHaveCount(0);
    await noAxeViolations(page);
    await page.goto("/install/shops");
    await settled(page, "desktop-qr");
    await expect(page.getByTestId("install-other")).toHaveAttribute("href", "/install");
    await expect(page.getByTestId("install-play")).toHaveCount(0);
  });
});

test("[DI-06] each page links its own manifest; the shop manifest and its icons answer without credentials", async ({
  page,
  playwright,
}) => {
  await page.goto("/install/shops");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/shop.webmanifest");
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await page.goto("/install");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );

  const bare = await playwright.request.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const res = await bare.get("/shop.webmanifest");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/manifest+json");
    const shop = (await res.json()) as { id: string; start_url: string; icons: { src: string }[] };
    expect(shop.id).toBe("/dashboard");
    expect(shop.start_url).toBe("/dashboard");
    for (const icon of shop.icons) expect((await bare.get(icon.src)).status(), icon.src).toBe(200);
    const root = (await (await bare.get("/manifest.webmanifest")).json()) as {
      id: string;
      start_url: string;
    };
    expect(root).toMatchObject({ id: "/", start_url: "/wallet" });
  } finally {
    await bare.dispose();
  }
});

test.describe("motion", () => {
  // A phone without a prompt keeps "Install now" on screen after hydration.
  test.use({ userAgent: ANDROID_FIREFOX });

  test("[DI-06] reduced motion: everything is shown at once, nothing animates in", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/install");
    await expect(page.locator("html")).toHaveClass(/\brm\b/);
    const animated = await page.evaluate(
      () =>
        [...document.querySelectorAll(".install-rise, .install-float")].flatMap((el) =>
          el.getAnimations(),
        ).length,
    );
    expect(animated).toBe(0);
    const opacity = await page
      .getByRole("heading", { level: 1 })
      .evaluate((el) => getComputedStyle(el.parentElement as HTMLElement).opacity);
    expect(opacity).toBe("1");
  });

  test("[DI-06] motion: the rise and float animate transform and opacity only, within the expressive tier", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/install");
    const anims = await page.evaluate(() =>
      [...document.querySelectorAll(".install-rise, .install-float")]
        .flatMap((el) => el.getAnimations())
        .map((a) => {
          const effect = a.effect as KeyframeEffect;
          const props = effect
            .getKeyframes()
            .flatMap((k) =>
              Object.keys(k).filter(
                (p) => !["offset", "computedOffset", "easing", "composite"].includes(p),
              ),
            );
          const t = effect.getTiming();
          return { name: (a as CSSAnimation).animationName, props, duration: Number(t.duration) };
        }),
    );
    expect(anims.length).toBeGreaterThan(0);
    for (const a of anims) {
      for (const p of a.props) expect(["opacity", "transform"], `${a.name}: ${p}`).toContain(p);
      if (a.name === "install-rise") expect(a.duration).toBeLessThanOrEqual(760);
    }
    // The button never animates in: there from the first paint.
    expect(
      await page.getByTestId("install-now").evaluate((el) => {
        let node: Element | null = el;
        while (node) {
          if (node.classList.contains("install-rise")) return true;
          node = node.parentElement;
        }
        return false;
      }),
    ).toBe(false);
  });
});

test("[DI-06] the shop's Settings links to the shop app's install page", async ({
  page,
  signInAs,
}) => {
  await signInAs("owner");
  await page.goto("/dashboard/settings");
  const link = page.getByTestId("settings-install");
  await expect(link).toHaveText("Install on your phone");
  await expect(link).toHaveAttribute("href", "/install/shops");
});
