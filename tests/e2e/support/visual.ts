/**
 * Visual regression harness for the 20 key screens (P5-10; DESIGN §15, TESTING §1).
 *
 * One baseline per screen × project (mobile WebKit `iphone14`, mobile Chromium `pixel7`, desktop `desktop1440`)
 * × OS (`-darwin` from the Mac, `-linux` from `pnpm e2e:linux`; playwright.config's `snapshotPathTemplate`).
 * A shot is deterministic only when nothing on the page depends on the run:
 * - clock: the page's `Date` is frozen at `VISUAL_CLOCK` (timers still run, so hydration and effects do);
 *   text the server renders from its own clock is masked by the spec (E2E can't move the server's clock);
 * - data: seeded through the test API with fixed names; anything a factory randomises (shop codes, emails) is
 *   masked, or marked `data-visual-mask` in the app where no locator reaches it;
 * - fonts: `document.fonts.ready` and every `<img>` decoded before the shot;
 * - motion: reduced motion emulated and Playwright's `animations: "disabled"` (finite animations jump to their
 *   end, infinite ones back to their start); the caret hidden;
 * - live data: SSE off (`/api/sse/**` requests are held unanswered, so no event can change the page mid-shot).
 *
 * Unit test: tests/support/e2e-visual.test.ts (outside tests/e2e, which Playwright collects `*.test.ts` from).
 */
import { expect, type Locator, type Page } from "@playwright/test";

/** DESIGN §15's screen table, in order (the unit test checks the names against the doc). */
export const VISUAL_SCREENS = [
  { n: 1, name: "Shop landing (after scan)", slug: "shop-landing", portal: "customer" },
  { n: 2, name: "Sign in", slug: "sign-in", portal: "customer" },
  { n: 3, name: "Wallet", slug: "wallet", portal: "customer" },
  { n: 4, name: "Shop page", slug: "shop-page", portal: "customer" },
  { n: 5, name: "Gold Vault", slug: "gold-vault", portal: "customer" },
  { n: 6, name: "Rate your visit", slug: "rate-your-visit", portal: "customer" },
  { n: 7, name: "Offers feed", slug: "offers-feed", portal: "customer" },
  { n: 8, name: "Offer detail", slug: "offer-detail", portal: "customer" },
  { n: 9, name: "Marketplace", slug: "marketplace", portal: "customer" },
  { n: 10, name: "Listing detail", slug: "listing-detail", portal: "customer" },
  { n: 11, name: "Create listing", slug: "create-listing", portal: "customer" },
  { n: 12, name: "Me", slug: "me", portal: "customer" },
  { n: 13, name: "Notifications", slug: "notifications", portal: "customer" },
  { n: 14, name: "Shop registration", slug: "shop-registration", portal: "public" },
  { n: 15, name: "Shop dashboard home", slug: "shop-dashboard-home", portal: "shop" },
  { n: 16, name: "Customer profile (CRM)", slug: "customer-profile", portal: "shop" },
  { n: 17, name: "Create offer", slug: "create-offer", portal: "shop" },
  { n: 18, name: "Points requests and member scan", slug: "points-requests", portal: "shop" },
  { n: 19, name: "Super admin overview", slug: "admin-overview", portal: "admin" },
  {
    n: 20,
    name: "Application review and activation",
    slug: "application-review",
    portal: "admin",
  },
] as const;

export type VisualScreen = (typeof VISUAL_SCREENS)[number];

/** The three projects that hold baselines: mobile WebKit, mobile Chromium, desktop (TESTING §1). */
export const VISUAL_PROJECTS = ["iphone14", "pixel7", "desktop1440"] as const;

/** Largest share of pixels that may differ from the baseline (TESTING §1: 0.2%). */
export const VISUAL_THRESHOLD = 0.002;

/**
 * The page clock for every shot: Monday 7 Dec 2026, 10:30 in London (GMT in December, so no daylight saving
 * shift between the UTC instant and what the page shows). A weekday morning: shops seeded with ordinary hours
 * are open, and greetings read "Good morning".
 */
export const VISUAL_CLOCK = "2026-12-07T10:30:00.000Z";

export function isVisualProject(name: string): boolean {
  return (VISUAL_PROJECTS as readonly string[]).includes(name);
}

/** `screen-02-sign-in.png`, or `screen-06-rate-your-visit-sent.png` for a named state of the screen. */
export function visualShotName(n: number, state?: string): string {
  const screen = VISUAL_SCREENS.find((s) => s.n === n);
  if (!screen) throw new Error(`no key screen ${String(n)} (DESIGN §15 has 1–20)`);
  if (state !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(state))
    throw new Error(`visual state "${state}" must be a lower-case slug`);
  return `screen-${String(n).padStart(2, "0")}-${screen.slug}${state ? `-${state}` : ""}.png`;
}

/**
 * Before the first `goto`: reduced motion, the fixed page clock and SSE off. Live streams are held, not
 * refused: a refused stream would switch the page to its degraded 15 s polling and change what it shows.
 */
export async function prepareVisual(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(VISUAL_CLOCK));
  await page.route("**/api/sse/**", () => {
    // Held unanswered: the stream stays "connecting" and no event reaches the page. Aborted at teardown
    // (the shared guard ignores aborted requests).
  });
}

/** Waits for web fonts and every image on the page, then compares the page with its baseline. */
export async function expectScreen(
  page: Page,
  n: number,
  opts: { state?: string; mask?: Locator[]; fullPage?: boolean } = {},
): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((img) =>
        img.complete ? Promise.resolve() : img.decode().catch(() => undefined),
      ),
    );
  });
  await expect(page).toHaveScreenshot(visualShotName(n, opts.state), {
    animations: "disabled",
    caret: "hide",
    fullPage: opts.fullPage ?? true,
    maxDiffPixelRatio: VISUAL_THRESHOLD,
    mask: [page.locator("[data-visual-mask]"), ...(opts.mask ?? [])],
  });
}
