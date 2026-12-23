/**
 * Draws the Android app's graphics (P5-04) from the app's own icon (`app-icons.ts`), colours and fonts: the Play icon
 * and feature graphic, and the white-on-clear coin Android needs for the status bar (the app's, and a web push notification's badge). Run
 * `pnpm tsx scripts/twa-graphics.ts` after a change and commit the PNGs; nothing runs this at build time.
 */
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { iconSvg } from "./app-icons";
import { isDirectRun } from "../src/lib/is-direct-run";
import { colourTokens as c } from "../src/styles/tokens";

const font = (file: string): string =>
  `data:font/ttf;base64,${readFileSync(`assets/fonts/${file}`).toString("base64")}`;

/** Android paints every opaque pixel of a notification icon white, so this one is a shape on nothing. */
const MONOCHROME = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="14 14 72 72">
  <path fill="#fff" fill-rule="evenodd" d="M50 17a33 33 0 1 0 0 66a33 33 0 1 0 0-66zm0 6a27 27 0 1 1 0 54a27 27 0 1 1 0-54z"/>
  <path fill="#fff" d="M35 65V35h5.5L50 49.500 59.500 35H65v30h-7V48l-6.800 10.200h-2.400L42 48v17z"/>
</svg>`;

const featureGraphic = (): string => `<style>
  @font-face { font-family: F; src: url(FRAUNCES) }
  @font-face { font-family: M; src: url(MANROPE) }
  body { display: flex; align-items: center; gap: 12px; padding: 0 72px 0 48px; box-sizing: border-box;
    background: radial-gradient(circle at 22% 45%, #fff, ${c.pearl} 45%, ${c["gold-light"]} 150%) }
  svg { width: 400px; height: 400px; flex: none }
  h1 { font: 600 84px/1.05 F, serif; letter-spacing: -.02em; color: ${c.ink}; margin: 0 0 18px }
  p { font: 600 31px/1.35 M, sans-serif; color: ${c["ink-2"]}; margin: 0 }
</style>${iconSvg("14 14 72 72").replace('<rect width="100" height="100" fill="#fffcf5"/>', "")}
<div><h1>Moz Rewards</h1><p>Collect gold with every visit.</p></div>`;

async function main(): Promise<void> {
  const browser = await chromium.launch();
  try {
    for (const { file, width, height, html, clear } of [
      {
        file: "twa/listing/icon-512.png",
        width: 512,
        height: 512,
        html: iconSvg("9 9 82 82"),
        clear: false,
      },
      {
        file: "twa/listing/feature-graphic.png",
        width: 1024,
        height: 500,
        html: featureGraphic(),
        clear: false,
      },
      {
        file: "twa/icons/monochrome-512.png",
        width: 512,
        height: 512,
        html: MONOCHROME,
        clear: true,
      },
      // `PUSH_BADGE` in public/sw.js: 24 dp on the densest screens.
      {
        file: "public/icons/badge-96.png",
        width: 96,
        height: 96,
        html: MONOCHROME,
        clear: true,
      },
    ]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.setContent(
        `<style>html,body{margin:0;width:${String(width)}px;height:${String(height)}px}svg{display:block}</style>${html
          .replace("FRAUNCES", () => font("Fraunces-Display.ttf"))
          .replace("MANROPE", () => font("Manrope-Medium.ttf"))}`,
      );
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: file, omitBackground: clear });
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (isDirectRun(import.meta.url)) void main();
