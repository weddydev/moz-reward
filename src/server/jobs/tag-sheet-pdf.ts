import "server-only";
import { formatTagId } from "@/lib/nfc-tag";
import { LONDON_TZ } from "@/lib/time";
import { type Doc, drawQr, glyphCheck, kitText, newPrintDoc } from "./kit-pdf";

/**
 * The printable sheet of an NFC tag batch (P2-14, docs/phases/P2-14-plan.md §3), rendered in the worker only.
 * A4 portrait, 3 × 4 cells per page, one per tag: the tag URL's QR (vector, what the sticker is programmed with),
 * the tag ID in groups of four, and the shop's name and code, so whoever programs and posts the tags can match
 * each sticker to its shop. A dashed rule marks each cell for cutting. Every page has a header naming the batch.
 * Fonts as the kit (embedded subsets, no standard font written).
 */

export type SheetTag = { publicId: string; url: string; shopName: string; shopCode: string };
export type TagSheetInput = {
  batchId: string;
  /** Written as the PDF's creation date and printed in the header (`7 Nov 2026`), so the same input renders the same file. */
  createdAt: Date;
  tags: SheetTag[];
};

const PT_PER_MM = 72 / 25.4;
export const A4_PT = { width: 210 * PT_PER_MM, height: 297 * PT_PER_MM } as const;
const MARGIN = 12 * PT_PER_MM;
const HEADER = 10 * PT_PER_MM;
export const GRID = { cols: 3, rows: 4 } as const;
export const PER_PAGE = GRID.cols * GRID.rows;
export const CELL = {
  width: (A4_PT.width - 2 * MARGIN) / GRID.cols,
  height: (A4_PT.height - 2 * MARGIN - HEADER) / GRID.rows,
} as const;
/** 40 mm: comfortably above the size a phone camera needs for the tag URL's QR. */
export const QR_PT = 40 * PT_PER_MM;

const INK = "#1a140a";
const INK_2 = "#5b4f3c";
const RULE = "#c9b98f";

/** Where tag `index` (0-based) goes: its page (0-based) and its cell's top-left corner in points. */
export function sheetCell(index: number): { page: number; x: number; y: number } {
  const page = Math.floor(index / PER_PAGE);
  const slot = index % PER_PAGE;
  const col = slot % GRID.cols;
  const row = Math.floor(slot / GRID.cols);
  return { page, x: MARGIN + col * CELL.width, y: MARGIN + HEADER + row * CELL.height };
}

export const sheetPages = (count: number): number => Math.max(1, Math.ceil(count / PER_PAGE));

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: LONDON_TZ,
});

function newDoc(input: TagSheetInput): Doc {
  return newPrintDoc({
    size: [A4_PT.width, A4_PT.height],
    title: "NFC tag batch",
    createdAt: input.createdAt,
  });
}

function header(doc: Doc, input: TagSheetInput, page: number, pages: number): void {
  const text = `Moz Rewards · NFC tag batch ${input.batchId.slice(0, 8)} · ${DATE.format(input.createdAt)} · ${String(input.tags.length)} tags · page ${String(page + 1)} of ${String(pages)}`;
  doc
    .font("body")
    .fontSize(8)
    .fillColor(INK_2)
    .text(text, MARGIN, MARGIN, { width: A4_PT.width - 2 * MARGIN, lineBreak: false });
}

/** One line in a cell: names over 36 characters are cut at 35 with an ellipsis (Manrope has the glyph). */
export function shortName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 36 ? `${chars.slice(0, 35).join("").trimEnd()}…` : name;
}

function cell(doc: Doc, tag: SheetTag, x: number, y: number): void {
  doc
    .save()
    .lineWidth(0.5)
    .dash(3, { space: 3 })
    .strokeColor(RULE)
    .rect(x, y, CELL.width, CELL.height)
    .stroke()
    .restore();
  const qrX = x + (CELL.width - QR_PT) / 2;
  const qrY = y + 8;
  drawQr(doc, tag.url, qrX, qrY, QR_PT);
  const width = CELL.width - 12;
  let line = qrY + QR_PT + 6;
  doc
    .font("bold")
    .fontSize(9)
    .fillColor(INK)
    .text(formatTagId(tag.publicId), x + 6, line, { width, align: "center", lineBreak: false });
  line += 13;
  const name = shortName(kitText(tag.shopName, glyphCheck(doc, "body"), 200)) || tag.shopCode;
  doc
    .font("body")
    .fontSize(8)
    .fillColor(INK_2)
    .text(name, x + 6, line, { width, align: "center", lineBreak: false });
  line += 11;
  doc
    .font("bold")
    .fontSize(8)
    .fillColor(INK_2)
    .text(`Shop code ${tag.shopCode}`, x + 6, line, {
      width,
      align: "center",
      lineBreak: false,
    });
}

/** Renders the whole sheet; `tags` in print order (the job orders them by shop, then by tag). */
export async function renderTagSheetPdf(input: TagSheetInput): Promise<Buffer> {
  const doc = newDoc(input);
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on("error", reject);
  });
  const pages = sheetPages(input.tags.length);
  header(doc, input, 0, pages);
  input.tags.forEach((tag, i) => {
    const at = sheetCell(i);
    if (i > 0 && i % PER_PAGE === 0) {
      doc.addPage({ size: [A4_PT.width, A4_PT.height], margin: 0 });
      header(doc, input, at.page, pages);
    }
    cell(doc, tag, at.x, at.y);
  });
  doc.end();
  return done;
}
