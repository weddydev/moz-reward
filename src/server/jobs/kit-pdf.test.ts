import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BLEED_MM,
  fitShopName,
  KIT_HEADLINE,
  type KitInput,
  type KitKind,
  kitText,
  monogramLetter,
  NAME_BOX,
  renderKitPdf,
  TRIM_MM,
} from "./kit-pdf";
import {
  crop,
  decodeQr,
  pdfPageText as pageText,
  type Raster,
  rasterPng,
  renderPdfPage,
} from "../../../tests/support/pdf-render";

/**
 * P2-06 QR & NFC kit PDFs (PRODUCT §14): rendered to an image with pdf.js and read back the way a printer and a
 * phone would: the page size and boxes, every font embedded, and the QR decoding to the shop's own URL.
 */

const URL_QR = "https://staging.mozrewards.com/s/K7M2QX?src=qr";
const PT = 72 / 25.4;
const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;

const input = (over: Partial<KitInput> = {}): KitInput => ({
  kind: "poster",
  shopName: "Bean There Café",
  shopCode: "K7M2QX",
  qrUrl: URL_QR,
  logoPng: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  ...over,
});

function logoPng(): Buffer {
  const c = createCanvas(256, 256);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#2f7d5b";
  ctx.fillRect(0, 0, 256, 256);
  return c.toBuffer("image/png");
}

const pdfs = new Map<KitKind, Buffer>();
beforeAll(async () => {
  for (const kind of ["poster", "tent"] as const)
    pdfs.set(kind, await renderKitPdf(input({ kind })));
});
const pdf = (kind: KitKind): Buffer => pdfs.get(kind) ?? Buffer.alloc(0);

describe("[P2-06] kit PDFs: page size, bleed and trim", () => {
  it.each(["poster", "tent"] as const)(
    "%s is one page of A5 plus 3 mm bleed on each side, with a TrimBox at A5",
    async (kind) => {
      const { info, pageCount } = await renderPdfPage(pdf(kind), { scale: 0.5 });
      expect(pageCount).toBe(1);
      const [x0, y0, x1, y1] = info.view as [number, number, number, number];
      expect(close(x1 - x0, (TRIM_MM.width + 2 * BLEED_MM) * PT)).toBe(true);
      expect(close(y1 - y0, (TRIM_MM.height + 2 * BLEED_MM) * PT)).toBe(true);
      const raw = pdf(kind).toString("latin1");
      const trim = /\/TrimBox \[([\d. ]+)\]/.exec(raw)?.[1]?.split(" ").map(Number) ?? [];
      expect(trim).toHaveLength(4);
      const [tx0, ty0, tx1, ty1] = trim as [number, number, number, number];
      expect(close(tx0, BLEED_MM * PT) && close(ty0, BLEED_MM * PT)).toBe(true);
      expect(close(tx1 - tx0, TRIM_MM.width * PT)).toBe(true);
      expect(close(ty1 - ty0, TRIM_MM.height * PT)).toBe(true);
      expect(raw).toMatch(/\/BleedBox \[0 0 /);
    },
  );
});

describe("[P2-06] kit PDFs: fonts", () => {
  it.each(["poster", "tent"] as const)(
    "%s embeds every font it uses (no standard, non-embedded font)",
    async (kind) => {
      const { info } = await renderPdfPage(pdf(kind), { scale: 0.5 });
      expect(info.fonts.length).toBeGreaterThanOrEqual(3);
      expect(info.fonts.filter((f) => !f.embedded)).toEqual([]);
      const raw = pdf(kind).toString("latin1");
      expect(raw).not.toMatch(/\/Subtype \/Type1/);
      expect(raw).not.toContain("Helvetica");
      expect((raw.match(/\/FontFile2/g) ?? []).length).toBe(info.fonts.length);
    },
  );
});

describe("[P2-06] kit PDFs: the QR decodes to the shop's URL", () => {
  it("poster: the rendered page's QR reads as the /s/<code>?src=qr URL", async () => {
    const { raster } = await renderPdfPage(pdf("poster"), { scale: 2 });
    expect(decodeQr(raster)).toBe(URL_QR);
  });

  it("table tent: both faces' QRs read as the URL (the back face is the front turned 180°)", async () => {
    const { raster } = await renderPdfPage(pdf("tent"), { scale: 2 });
    const half = Math.floor(raster.height / 2);
    const top: Raster = crop(raster, [0, 0, raster.width, half]);
    const bottom: Raster = crop(raster, [0, half, raster.width, raster.height - half]);
    expect(decodeQr(bottom)).toBe(URL_QR);
    expect(decodeQr(top)).toBe(URL_QR);
  });

  it("the environment's domain is what the QR carries (production URL)", async () => {
    const url = "https://app.mozrewards.com/s/AB3CDE?src=qr";
    const bytes = await renderKitPdf(input({ qrUrl: url, shopCode: "AB3CDE" }));
    const { raster } = await renderPdfPage(bytes, { scale: 2 });
    expect(decodeQr(raster)).toBe(url);
  });
});

describe("[P2-06] kit PDFs: copy, names and the logo", () => {
  it("prints the headline, the shop name and the shop code", async () => {
    const text = await pageText(pdf("poster"));
    expect(text).toContain(KIT_HEADLINE);
    expect(text).toContain("Bean There Café");
    // Letter-spaced, so the text layer may split it into single characters.
    expect(text.replace(/\s/g, "")).toContain("K7M2QX");
  });

  it("a name with accents and & prints as written; emoji and control characters are dropped", async () => {
    const bytes = await renderKitPdf(input({ shopName: "Zoë’s Crème & Brûlée 🍰\u0007" }));
    const text = await pageText(bytes);
    expect(text).toContain("Zoë’s Crème & Brûlée");
    expect(text).not.toContain("🍰");
  });

  it.each([
    ["poster", "The Very Long Name of a Family Run Coffee House and Bakery on the High Street ok"],
    ["tent", "The Very Long Name of a Family Run Coffee House and Bakery on the High Street ok"],
    ["poster", "W".repeat(80)],
    ["tent", "W".repeat(80)],
  ] as const)(
    "%s: an 80-character name shrinks or wraps into its box, never clipped",
    (kind, name) => {
      const fit = fitShopName(kind, name);
      expect(fit.text).toHaveLength(80);
      expect(fit.size).toBeGreaterThanOrEqual(NAME_BOX[kind].minSize);
      expect(fit.height).toBeLessThanOrEqual(NAME_BOX[kind].height);
    },
  );

  it.each(["poster", "tent"] as const)(
    "[P5-14] %s: a name with < and > is drawn as typed, with no link or script",
    async (kind) => {
      const bytes = await renderKitPdf(input({ kind, shopName: "<b>Ana</b> & Co" }));
      expect(await pageText(bytes)).toContain("<b>Ana</b> & Co");
      const raw = bytes.toString("latin1");
      for (const name of ["/Annot", "/URI", "/JavaScript"]) expect(raw, name).not.toContain(name);
    },
  );

  it("a short name keeps the largest size", () => {
    expect(fitShopName("poster", "Kiln").size).toBe(NAME_BOX.poster.maxSize);
  });

  it("no logo: a gold monogram with the name's first letter; a logo: the image is drawn", async () => {
    const without = await pageText(await renderKitPdf(input({ shopName: "élan bakery" })));
    expect(without).toMatch(/(^|\s)É(\s|$)/);
    const withLogo = await renderKitPdf(input({ logoPng: logoPng() }));
    expect(withLogo.toString("latin1")).toMatch(/\/Subtype \/Image/);
    expect(pdf("poster").toString("latin1")).not.toMatch(/\/Subtype \/Image/);
    const { raster } = await renderPdfPage(withLogo, { scale: 2 });
    expect(decodeQr(raster)).toBe(URL_QR);
  });
});

describe("[P2-06] kitText and monogramLetter", () => {
  const latin = (cp: number): boolean => cp < 0x250 || cp === 0x2019;
  it("keeps letters the font has, strips an accent it lacks, drops the rest", () => {
    expect(kitText("  Café\t&\nCo  ", latin)).toBe("Café & Co");
    expect(kitText("Ạn", latin)).toBe("An");
    expect(kitText("Tea 🍵 House​", latin)).toBe("Tea House");
    expect(kitText("中文", latin)).toBe("");
  });
  it("cuts to the maximum length", () => {
    expect(kitText("abcdef", latin, 3)).toBe("abc");
  });
  it("the monogram is the first letter or digit, upper-cased", () => {
    expect(monogramLetter("  & élan")).toBe("É");
    expect(monogramLetter("7 Seas")).toBe("7");
    expect(monogramLetter("&&")).toBe("M");
  });
});

/** Verify (P2-06): `KIT_PNG_DIR=<dir> pnpm vitest run src/server/jobs/kit-pdf.test.ts` writes the renders to look at. */
describe.runIf(process.env.KIT_PNG_DIR)("[P2-06] kit renders for inspection", () => {
  it("writes poster and tent PNGs (monogram and logo, short and long names)", async () => {
    const dir = process.env.KIT_PNG_DIR ?? "";
    mkdirSync(dir, { recursive: true });
    const long = "The Very Long Name of a Family Run Coffee House & Bakery on the High Street";
    const cases = [
      ["poster-monogram", input({ kind: "poster" })],
      ["tent-monogram", input({ kind: "tent" })],
      ["poster-logo-long", input({ kind: "poster", shopName: long, logoPng: logoPng() })],
      [
        "tent-logo-accents",
        input({ kind: "tent", shopName: "Zoë’s Crème & Brûlée", logoPng: logoPng() }),
      ],
    ] as const;
    for (const [name, data] of cases) {
      const { raster } = await renderPdfPage(await renderKitPdf(data), { scale: 1.5 });
      writeFileSync(join(dir, `${name}.png`), rasterPng(raster));
    }
  });
});
