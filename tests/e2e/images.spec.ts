import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import nextConfig from "../../next.config";
import { expect, newClientContext, test } from "./support/test";
import { processUploads } from "./support/uploads";
import type { Locator, Page } from "@playwright/test";

/**
 * P5-08 step E (production build): the demo shops' covers as the image optimiser serves them (DESIGN §12: AVIF/WebP,
 * cover ≤ 120 KB). Every cover at every width a cover's `srcset` lists (`deviceSizes`), for an AVIF browser and a
 * WebP-only one. The bytes go to `.artifacts/images/served.json` for the audit table (`docs/plans/p5-08.md` §9).
 */
const COVER_MAX_BYTES = 120 * 1024;
const COVERS = readdirSync(path.join(__dirname, "../../public/demo/shops"))
  .filter((f) => f.endsWith("-cover.jpg"))
  .sort();
const WIDTHS = nextConfig.images?.deviceSizes ?? [];
const ACCEPT = {
  avif: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  webp: "image/webp,image/apng,image/*,*/*;q=0.8",
} as const;

test("[P5-08] demo covers are served as AVIF or WebP, each ≤ 120 KB at every srcset width", async ({
  request,
}, info) => {
  test.skip(info.project.name !== "chromium", "server-side bytes: the same for every browser");
  expect(COVERS.length).toBeGreaterThan(0);
  expect(WIDTHS.length).toBeGreaterThan(0);
  const served: { file: string; width: number; format: string; bytes: number }[] = [];
  for (const file of COVERS) {
    for (const width of WIDTHS) {
      for (const [format, accept] of Object.entries(ACCEPT)) {
        const url = `/_next/image?url=${encodeURIComponent(`/demo/shops/${file}`)}&w=${String(width)}&q=75`;
        const res = await request.get(url, { headers: { accept } });
        const what = `${file} w=${String(width)} ${format}`;
        expect(res.status(), what).toBe(200);
        expect(res.headers()["content-type"], what).toBe(`image/${format}`);
        const bytes = (await res.body()).length;
        expect(bytes, what).toBeLessThanOrEqual(COVER_MAX_BYTES);
        served.push({ file, width, format, bytes });
      }
    }
  }
  const dir = path.join(process.cwd(), ".artifacts", "images");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "served.json"), `${JSON.stringify(served, null, 2)}\n`);
});

/** A detailed 2400×1350 JPEG (noise over a gradient): big enough for every cover and logo width. */
async function bigPhoto(): Promise<Buffer> {
  const [w, h] = [2400, 1350];
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i += 3) {
    const p = i / 3;
    const n = (p * 2654435761) % 64;
    raw[i] = ((p % w) / 10 + n) % 256;
    raw[i + 1] = (Math.floor(p / w) / 6 + n) % 256;
    raw[i + 2] = 90 + (n % 40);
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

async function uploadVia(page: Page, slot: "logo" | "cover", photo: Buffer): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId(`settings-${slot}-change`).click();
  await (await chooser).setFiles({ name: `${slot}.jpg`, mimeType: "image/jpeg", buffer: photo });
  const dialog = page.getByRole("dialog", {
    name: slot === "logo" ? "Crop your logo" : "Crop your cover photo",
  });
  await expect(dialog).toBeVisible();
  await page.getByTestId("cropper-use").click();
  await expect(dialog).toBeHidden();
}

/** The file the browser chose for an image (after it loaded) and its size as served. */
async function chosen(page: Page, img: Locator): Promise<{ url: string; bytes: number }> {
  await expect(img).toHaveJSProperty("complete", true, { timeout: 15_000 });
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  const url = await img.evaluate((el: HTMLImageElement) => el.currentSrc);
  const res = await page.request.get(url);
  expect(res.status(), url).toBe(200);
  return { url, bytes: (await res.body()).length };
}

test("[P5-08] an uploaded cover and logo are served at the size shown: AVIF/WebP srcsets, a small file picked", async ({
  page,
  browser,
  baseURL,
  signInAs,
}, info) => {
  test.skip(info.project.name !== "chromium", "srcset choice by width; one browser is enough");
  test.slow(true, "two uploads through the real image job (AVIF + WebP encodes)");
  const owner = await signInAs("owner");
  if (!owner.shopId || !owner.shopCode) throw new Error("owner without a shop");
  const photo = await bigPhoto();
  await page.goto("/dashboard/settings");
  await uploadVia(page, "cover", photo);
  await processUploads(page, owner.shopId);
  await uploadVia(page, "logo", photo);
  await processUploads(page, owner.shopId);

  const served: Record<string, { url: string; bytes: number }> = {};
  // Desktop (1280 px, 1x): the cover is 580 px wide → the 640 file; the 60 px logo → the 128 file. AVIF first.
  await page.goto(`/s/${owner.shopCode}`);
  const cover = page.getByTestId("landing-cover");
  const sources = page.locator("picture:has([data-testid=landing-cover]) source");
  await expect(sources).toHaveAttribute("type", "image/avif");
  await expect(sources).toHaveAttribute(
    "srcset",
    /-aw_640_1280_1920-640\.avif 640w, .+ 1280w, .+ 1920w$/,
  );
  await expect(cover).toHaveAttribute("srcset", /-aw_640_1280_1920-640\.webp 640w, .+ 1920w$/);
  await expect(cover).toHaveAttribute("sizes", /580px/);
  served.desktopCover = await chosen(page, cover);
  expect(served.desktopCover.url).toMatch(/-640\.avif$/);
  const logo = page.getByTestId("shop-logo").locator("img");
  await expect(logo).toHaveAttribute("sizes", "60px");
  served.desktopLogo = await chosen(page, logo);
  expect(served.desktopLogo.url).toMatch(/-128\.avif$/);

  // A 390 px, 3x phone: the cover fills the width (1170 device px) → the 1280 file; the logo (180 device px) → the 128 or 256 file (Chromium weighs the two), never the 512.
  const phone = await newClientContext(browser, baseURL ?? "", {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    // Not `isMobile`: desktop Chromium's mobile emulation selects before it applies the meta viewport (the 980 px
    // default × 3 → the 1920 file), seen 16 Dec; a real phone not checked, KI-265. A 390 px layout viewport
    // at 3x is the same box a phone has.
  });
  try {
    const p = await phone.newPage();
    await p.goto(`/s/${owner.shopCode}`);
    served.phoneCover = await chosen(p, p.getByTestId("landing-cover"));
    expect(served.phoneCover.url).toMatch(/-1280\.avif$/);
    served.phoneLogo = await chosen(p, p.getByTestId("shop-logo").locator("img"));
    expect(served.phoneLogo.url).toMatch(/-(128|256)\.avif$/);
  } finally {
    await phone.close();
  }
  for (const [what, s] of Object.entries(served))
    expect(s.bytes, what).toBeLessThanOrEqual(COVER_MAX_BYTES);
  const dir = path.join(process.cwd(), ".artifacts", "images");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "uploaded.json"), `${JSON.stringify(served, null, 2)}\n`);
});
