import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { tagUrl } from "@/lib/nfc-tag";
import {
  A4_PT,
  CELL,
  PER_PAGE,
  QR_PT,
  renderTagSheetPdf,
  type SheetTag,
  sheetCell,
  sheetPages,
  shortName,
} from "./tag-sheet-pdf";
import {
  crop,
  decodeQr,
  pdfPageText,
  rasterPng,
  renderPdfPage,
} from "../../../tests/support/pdf-render";

/**
 * P2-14 NFC tag batch sheet: rendered with pdf.js and read back the way a phone would. Every QR on every page
 * decodes to its own tag's URL (never a neighbour's), fonts are embedded, and the layout maths places tag 13 on
 * page 2.
 */

const APP = "https://staging.mozrewards.com";
const id = (n: number): string => n.toString(16).padStart(20, "0").replace(/^0/, "a");
const TAGS: SheetTag[] = Array.from({ length: PER_PAGE + 1 }, (_, i) => ({
  publicId: id(i + 1),
  url: tagUrl(id(i + 1), APP),
  shopName: i < 6 ? "Bean There Café" : "Ünïcode Shop 🍰 with a very long name that must not wrap",
  shopCode: i < 6 ? "K7M2QX" : "H4J6K8",
}));
const SCALE = 3;
let pdf: Buffer;

beforeAll(async () => {
  pdf = await renderTagSheetPdf({
    batchId: "0f6d3f4e-1111-4222-8333-944455556666",
    createdAt: new Date("2026-12-03T10:00:00Z"),
    tags: TAGS,
  });
});

describe("[P2-14] tag sheet layout", () => {
  it("12 cells per A4 page, filled row by row; tag 13 starts page 2", () => {
    expect(PER_PAGE).toBe(12);
    expect(sheetCell(0)).toMatchObject({ page: 0 });
    expect(sheetCell(1).x).toBeCloseTo(sheetCell(0).x + CELL.width);
    expect(sheetCell(3).y).toBeCloseTo(sheetCell(0).y + CELL.height);
    expect(sheetCell(12)).toEqual({ ...sheetCell(0), page: 1 });
    expect(sheetPages(0)).toBe(1);
    expect(sheetPages(12)).toBe(1);
    expect(sheetPages(500)).toBe(42);
  });

  it("a long shop name is cut to one line with an ellipsis", () => {
    expect(shortName("Bean There Café")).toBe("Bean There Café");
    const long = shortName("Ünïcode Shop with a very long name that must not wrap");
    expect(long).toBe("Ünïcode Shop with a very long name…");
    expect(long.endsWith("…")).toBe(true);
  });

  it("every cell fits the page and holds its QR", () => {
    for (let i = 0; i < PER_PAGE; i += 1) {
      const c = sheetCell(i);
      expect(c.x + CELL.width).toBeLessThanOrEqual(A4_PT.width);
      expect(c.y + CELL.height).toBeLessThanOrEqual(A4_PT.height);
    }
    expect(QR_PT + 50).toBeLessThan(CELL.height);
  });
});

describe("[P2-14] tag sheet PDF", () => {
  it("is A4 with every font embedded, two pages for 13 tags, and a header naming the batch", async () => {
    const { info, pageCount } = await renderPdfPage(pdf, { scale: 1 });
    expect(pageCount).toBe(2);
    expect(info.view[2]).toBeCloseTo(A4_PT.width, 1);
    expect(info.view[3]).toBeCloseTo(A4_PT.height, 1);
    expect(info.fonts.length).toBeGreaterThan(0);
    expect(info.fonts.every((f) => f.embedded)).toBe(true);
    const text = await pdfPageText(pdf);
    expect(text).toContain("NFC tag batch 0f6d3f4e");
    expect(text).toContain("3 Dec 2026");
    expect(text).toContain("page 1 of 2");
    expect(text).toContain("0000-0000-0000-0000-0001".replace(/^0/, "a"));
    expect(text).toContain("Shop code K7M2QX");
  });

  it("every QR on every page decodes to its own tag URL", async () => {
    for (const pageNumber of [1, 2]) {
      const { raster } = await renderPdfPage(pdf, { scale: SCALE, pageNumber });
      const first = (pageNumber - 1) * PER_PAGE;
      const count = Math.min(PER_PAGE, TAGS.length - first);
      for (let slot = 0; slot < count; slot += 1) {
        const c = sheetCell(first + slot);
        const box: [number, number, number, number] = [
          Math.floor(c.x * SCALE),
          Math.floor(c.y * SCALE),
          Math.floor(CELL.width * SCALE),
          Math.floor((QR_PT + 16) * SCALE),
        ];
        expect(decodeQr(crop(raster, box)), `page ${String(pageNumber)} cell ${String(slot)}`).toBe(
          TAGS[first + slot]?.url,
        );
      }
    }
    // Rasterises two pages and decodes 13 QRs: ~1 s alone, over 5 s under coverage on the WSL laptop (KI-127).
  }, 30_000);
});

describe.runIf(process.env.KIT_PNG_DIR)("[P2-14] tag sheet render for inspection", () => {
  it("writes both pages as PNG", async () => {
    const dir = process.env.KIT_PNG_DIR ?? "";
    mkdirSync(dir, { recursive: true });
    for (const pageNumber of [1, 2]) {
      const { raster } = await renderPdfPage(pdf, { scale: 1.5, pageNumber });
      writeFileSync(join(dir, `tag-sheet-${String(pageNumber)}.png`), rasterPng(raster));
    }
  });
});
