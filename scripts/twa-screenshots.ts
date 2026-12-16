/**
 * The Play listing's phone screenshots (P5-04), from a local PRODUCTION build with the demo seed only:
 *
 *   pnpm services:up && pnpm db:seed && pnpm build && pnpm start     (in one terminal)
 *   pnpm tsx --conditions=react-server scripts/twa-screenshots.ts     (in another; add names, e.g. 3-offers, to retake only those)
 *
 * Signs in as the demo customer through the real email link (Mailpit). 1080 × 1920: Play refuses a picture more than
 * twice as tall as it is wide, so the web manifest's taller screenshots can't be used. Look at every picture before
 * committing it.
 */
import "./load-env";
import { chromium, type Page } from "@playwright/test";
import { isDirectRun } from "../src/lib/is-direct-run";
import { DEMO_BREW_SHOP_ID } from "../src/server/demo-ids";
import { firstLink, latestEmailTo } from "../tests/support/mailpit";

const ORIGIN = "http://localhost:3000";
const CUSTOMER = "demo+moz-customer@mozrewards.test";
const SHOTS = [
  ["1-wallet", "/wallet"],
  ["2-vault", `/vault/${DEMO_BREW_SHOP_ID}`],
  ["3-offers", "/offers"],
  ["4-shop", `/shops/${DEMO_BREW_SHOP_ID}`],
  ["5-member-card", "/me"],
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

async function main(only: readonly string[]): Promise<void> {
  const unknown = only.filter((name) => !SHOTS.some(([shot]) => shot === name));
  if (unknown.length > 0) throw new Error(`twa: no such screenshot: ${unknown.join(", ")}`);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 432, height: 768 },
      deviceScaleFactor: 2.5,
      isMobile: true,
      hasTouch: true,
      locale: "en-GB",
      timezoneId: "Europe/London",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await signIn(page);
    for (const [name, path] of SHOTS) {
      if (only.length > 0 && !only.includes(name)) continue;
      await page.goto(`${ORIGIN}${path}`, { waitUntil: "load" });
      // Below the questions a new member sees first, and past the demo's mulled wine: no alcohol in a 13+ listing.
      // 8 px above the card, inside the 16 px gap, so the card above doesn't show.
      if (path === "/offers")
        await page
          .getByTestId("feed-offer")
          .filter({ hasText: "sourdough" })
          .evaluate((el) => {
            window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 8);
          });
      await page.waitForTimeout(2_500);
      await page.screenshot({ path: `twa/listing/screenshots/${name}.png` });
    }
  } finally {
    await browser.close();
  }
}

if (isDirectRun(import.meta.url)) void main(process.argv.slice(2));
