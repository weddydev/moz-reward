/**
 * The Play listing's phone screenshots (P5-04) and the web manifest's (P5-02: Chrome's install dialog), from a local
 * PRODUCTION build with the demo seed only, the Market off (the listing doesn't show it):
 *
 *   pnpm services:up && pnpm db:seed && pnpm build && FLAG_MARKETPLACE=off pnpm start     (in one terminal)
 *   pnpm tsx --conditions=react-server scripts/twa-screenshots.ts     (in another; add names, e.g. 3-offers, to retake only those)
 *
 * Signs in as the demo customer through the real email link (Mailpit). 1080 × 1920: Play refuses a picture more than
 * twice as tall as it is wide, so the web manifest's taller screenshots can't be used. A new size of a manifest
 * picture goes into `src/app/manifest.ts` too. Look at every picture before committing it.
 */
import "./load-env";
import { chromium, type Page } from "@playwright/test";
import { isDirectRun } from "../src/lib/is-direct-run";
import { DEMO_BREW_SHOP_ID } from "../src/server/demo-ids";
import { firstLink, latestEmailTo } from "../tests/support/mailpit";

const ORIGIN = "http://localhost:3000";
const CUSTOMER = "demo+moz-customer@mozrewards.test";
const WALLET = "/wallet";
const VAULT = `/vault/${DEMO_BREW_SHOP_ID}`;
const SHOP = `/shops/${DEMO_BREW_SHOP_ID}`;
const SIZES = {
  play: { viewport: { width: 432, height: 768 }, deviceScaleFactor: 2.5, isMobile: true },
  narrow: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true },
  wide: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false },
} as const;
const PLAY = "twa/listing/screenshots";
const MANIFEST = "public/screenshots";
const SHOTS = [
  ["1-wallet", WALLET, "play", PLAY],
  ["2-vault", VAULT, "play", PLAY],
  ["3-offers", "/offers", "play", PLAY],
  ["4-shop", SHOP, "play", PLAY],
  ["5-member-card", "/me", "play", PLAY],
  ["wallet-narrow", WALLET, "narrow", MANIFEST],
  ["vault-narrow", VAULT, "narrow", MANIFEST],
  ["wallet-wide", WALLET, "wide", MANIFEST],
] as const;

async function signIn(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/sign-in`);
  await page.getByLabel("Email").fill(CUSTOMER);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.waitForTimeout(3_000);
  const link = firstLink((await latestEmailTo(CUSTOMER)).text);
  if (!link?.startsWith(ORIGIN)) throw new Error("twa: no sign-in link for the local app");
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(`${ORIGIN}/wallet`);
}

/** Puts the page where the picture is good; each step waits for what it needs, so a changed page fails the run. */
async function frame(page: Page, path: string): Promise<void> {
  // Below the questions a new member sees first, and past the demo's mulled wine: no alcohol in a 13+ listing.
  // 8 px above the card, inside the 16 px gap, so the card above doesn't show.
  if (path === "/offers")
    await page
      .getByTestId("feed-offer")
      .filter({ hasText: "sourdough" })
      .evaluate((el) => {
        window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 8);
      });
  // The offers' heading stands clear above the dock instead of half behind it; at least 56 px down, past the logo row,
  // so no half of that shows either.
  if (path === SHOP)
    await page
      .getByTestId("shop-offers")
      .getByRole("heading")
      .first()
      .evaluate((el) => {
        const dock = document.querySelector(".m-dock");
        if (!dock) throw new Error("twa: no dock on the shop page");
        const over = el.getBoundingClientRect().bottom + 16 - dock.getBoundingClientRect().top;
        window.scrollTo(0, scrollY + Math.max(56, over));
      });
  // Without motion the gold sheen rests at its start, dark on the first digits: show it halfway, as it passes.
  if (path === WALLET)
    await page.locator(".m-t-num").evaluate((el) => {
      (el as HTMLElement).style.backgroundPosition = "50% 0";
    });
}

async function main(only: readonly string[]): Promise<void> {
  const unknown = only.filter((name) => !SHOTS.some(([shot]) => shot === name));
  if (unknown.length > 0) throw new Error(`twa: no such screenshot: ${unknown.join(", ")}`);
  const browser = await chromium.launch();
  try {
    const options = {
      locale: "en-GB",
      timezoneId: "Europe/London",
      reducedMotion: "reduce",
    } as const;
    const first = await browser.newContext({ ...options, ...SIZES.play, hasTouch: true });
    await signIn(await first.newPage());
    const storageState = await first.storageState();
    await first.close();
    for (const [name, path, size, folder] of SHOTS) {
      if (only.length > 0 && !only.includes(name)) continue;
      const context = await browser.newContext({
        ...options,
        ...SIZES[size],
        hasTouch: SIZES[size].isMobile,
        storageState,
      });
      const page = await context.newPage();
      await page.goto(`${ORIGIN}${path}`, { waitUntil: "load" });
      await frame(page, path);
      await page.waitForTimeout(2_500);
      await page.screenshot({ path: `${folder}/${name}.png` });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

if (isDirectRun(import.meta.url)) void main(process.argv.slice(2));
