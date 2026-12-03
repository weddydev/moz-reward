import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { KitKind } from "@/lib/kit";
import { QR_ERROR_CORRECTION, QR_QUIET_ZONE } from "@/server/services/shop-qr";

/**
 * The QR & NFC kit's print PDFs (P2-06, PRODUCT §14), rendered in the worker only (pdfkit never reaches the web
 * bundle; ESLint allows its import in the PDF renderers alone). Two kinds, both one A5 page with 3 mm bleed on
 * every side (MediaBox = BleedBox = A5 + 6 mm; TrimBox = A5):
 * - `poster`: A5 portrait, the shop's logo (or a gold monogram), name, "Tap or scan to collect gold", the QR
 *   and the shop code inside a Molten metal frame;
 * - `tent`: an A5 sheet folded across the middle into a standing A6 table tent; the top panel is the bottom one
 *   turned 180°, so both faces read upright once folded.
 * Fonts are the app's own (DESIGN §4), embedded as subsets: Fraunces (display instance: opsz 144, wght 560,
 * SOFT 30, WONK 1, as `.m-sec`) and Manrope 500/800, static instances in `assets/fonts` (OFL). No standard
 * (non-embedded) font is ever written: the document is created with `font: null`. Crop marks are left out: a
 * 3 mm bleed leaves no slug for them (the TrimBox tells the printer where to cut).
 */

export type { KitKind };

export type KitInput = {
  kind: KitKind;
  /** The name the shop shows customers (trading name, else legal name); cleaned and fitted here. */
  shopName: string;
  shopCode: string;
  /** The QR's target: the shop's `/s/<code>?src=qr` URL on this environment's domain. */
  qrUrl: string;
  /** The shop's square logo as PNG, or null for the gold monogram (no logo, or not processed yet). */
  logoPng: Buffer | null;
  /** Written as the PDF's creation date, so the same input renders the same document. */
  createdAt: Date;
};

export const KIT_HEADLINE = "Tap or scan to collect gold";
export const KIT_SUBLINE = "Hold your phone to the tag, or point your camera at the code.";

const MM = 72 / 25.4;
export const BLEED_MM = 3;
export const TRIM_MM = { width: 148, height: 210 } as const;
const BLEED = BLEED_MM * MM;
const TRIM_W = TRIM_MM.width * MM;
const TRIM_H = TRIM_MM.height * MM;
export const PAGE_PT = { width: TRIM_W + 2 * BLEED, height: TRIM_H + 2 * BLEED } as const;

// Brand colours (DESIGN §3 Molten tokens).
const PEARL = "#fffcf5";
const INK = "#1a140a";
const INK_2 = "#5b4f3c";
const GOLD_DEEP = "#7c5510";
const GOLD = "#d2a033";
const WHITE = "#ffffff";
/** `--metal` (tokens.css): 115deg, the same stops. */
const METAL_STOPS: readonly [number, string][] = [
  [0, "#6e4a0c"],
  [0.16, "#b9862a"],
  [0.32, "#ffe08a"],
  [0.4, "#fff6d6"],
  [0.52, "#e0ae3e"],
  [0.68, "#8e6417"],
  [0.84, "#f5cf6b"],
  [1, "#7c5510"],
];

const FONT_FILES = {
  display: "Fraunces-Display.ttf",
  body: "Manrope-Medium.ttf",
  bold: "Manrope-ExtraBold.ttf",
} as const;
export type FontName = keyof typeof FONT_FILES;

let fontCache: Record<FontName, Buffer> | null = null;

/** The kit fonts, read once from `assets/fonts` (the image copies it beside the worker bundle: /app). */
export function kitFonts(): Record<FontName, Buffer> {
  if (fontCache) return fontCache;
  const dir = join(process.cwd(), "assets", "fonts");
  const read = (file: string): Buffer => {
    try {
      return readFileSync(join(dir, file));
    } catch {
      throw new Error(`kit font missing: ${join(dir, file)}`);
    }
  };
  fontCache = {
    display: read(FONT_FILES.display),
    body: read(FONT_FILES.body),
    bold: read(FONT_FILES.bold),
  };
  return fontCache;
}

export type Doc = InstanceType<typeof PDFDocument>;
/** pdfkit's current fontkit font (not in its types); used only to ask which characters it can draw. */
type WithFont = { _font: { font: { hasGlyphForCodePoint(cp: number): boolean } } };

/**
 * Text the given font can draw: whitespace collapses to one space; control and format characters, emoji and any
 * other character without a glyph are dropped, except that a letter whose accent the font lacks keeps its bare
 * letter (NFKD). Cut to `max` characters.
 */
export function kitText(
  input: string,
  hasGlyph: (codePoint: number) => boolean,
  max = 120,
): string {
  let out = "";
  for (const ch of input.normalize("NFC")) {
    if (/\s/u.test(ch)) {
      out += " ";
      continue;
    }
    if (/\p{C}/u.test(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    if (hasGlyph(cp)) {
      out += ch;
      continue;
    }
    const bare = ch.normalize("NFKD").replace(/\p{M}/gu, "");
    if (bare && bare !== ch && Array.from(bare).every((c) => hasGlyph(c.codePointAt(0) ?? 0)))
      out += bare;
  }
  return Array.from(out.replace(/ {2,}/g, " ").trim()).slice(0, max).join("");
}

/** The monogram's letter: the name's first letter or digit, upper-cased; "M" for a name with neither. */
export function monogramLetter(name: string): string {
  const first = Array.from(name).find((c) => /[\p{L}\p{N}]/u.test(c));
  return (first ?? "M").toLocaleUpperCase("en-GB");
}

function setFont(doc: Doc, font: FontName, size: number): Doc {
  return doc.font(font).fontSize(size);
}

/** P2-14: also used by the tag batch sheet (tag-sheet-pdf.ts). */
export const glyphCheck =
  (doc: Doc, font: FontName) =>
  (cp: number): boolean => {
    doc.font(font);
    return (doc as unknown as WithFont)._font.font.hasGlyphForCodePoint(cp);
  };

export type FittedText = { size: number; height: number };

/** The shop name's box on each kit (points): wrapped to `width`, shrunk from `maxSize` until it fits `height`. */
export const NAME_BOX: Record<
  KitKind,
  { width: number; height: number; maxSize: number; minSize: number }
> = {
  poster: { width: TRIM_W - 32 * MM, height: 25 * MM, maxSize: 28, minSize: 13 },
  tent: { width: 72 * MM, height: 21 * MM, maxSize: 20, minSize: 9 },
};

/**
 * The largest size from `maxSize` down to `minSize` (half-point steps) at which `text`, wrapped to `width`,
 * fits `boxHeight`. At `minSize` it is used whatever its height (the box sizes in the layouts hold any 80
 * character name at the minimum; the renderer tests check the longest names).
 */
export function fitText(
  doc: Doc,
  text: string,
  font: FontName,
  box: { width: number; height: number; maxSize: number; minSize: number },
): FittedText {
  for (let size = box.maxSize; size >= box.minSize; size -= 0.5) {
    setFont(doc, font, size);
    const height = doc.heightOfString(text, { width: box.width, align: "center" });
    if (height <= box.height) return { size, height };
  }
  setFont(doc, font, box.minSize);
  return {
    size: box.minSize,
    height: doc.heightOfString(text, { width: box.width, align: "center" }),
  };
}

function metal(doc: Doc, x: number, y: number, w: number, h: number) {
  // 115deg CSS ≈ a diagonal running left-to-right, slightly downward, across the box.
  const angle = ((115 - 90) * Math.PI) / 180;
  const half = (Math.abs(w * Math.cos(angle)) + Math.abs(h * Math.sin(angle))) / 2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = Math.cos(angle) * half;
  const dy = Math.sin(angle) * half;
  const grad = doc.linearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  for (const [offset, colour] of METAL_STOPS) grad.stop(offset, colour);
  return grad;
}

/**
 * The QR as one filled path of dark modules (vector: sharp at any print size), quiet zone included in `size`.
 * P2-14: also draws the tag batch sheet's QRs.
 */
export function drawQr(doc: Doc, url: string, x: number, y: number, size: number): void {
  const qr = QRCode.create(url, { errorCorrectionLevel: QR_ERROR_CORRECTION });
  const n = qr.modules.size;
  const total = n + 2 * QR_QUIET_ZONE;
  const m = size / total;
  doc.rect(x, y, size, size).fill(WHITE);
  for (let r = 0; r < n; r += 1) {
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < n && qr.modules.get(r, c)) c += 1;
      // A hair of overlap so no renderer draws a seam between neighbouring modules.
      doc.rect(
        x + (QR_QUIET_ZONE + start) * m,
        y + (QR_QUIET_ZONE + r) * m,
        (c - start) * m + 0.05,
        m + 0.05,
      );
    }
  }
  doc.fill(INK);
}

function drawMark(doc: Doc, name: string, logo: Buffer | null, cx: number, cy: number, r: number) {
  doc
    .circle(cx, cy, r + 1.6)
    .fill(metal(doc, cx - r, cy - r, 2 * r, 2 * r))
    .circle(cx, cy, r);
  if (logo) {
    doc.save();
    doc.circle(cx, cy, r).clip();
    doc.rect(cx - r, cy - r, 2 * r, 2 * r).fill(WHITE);
    doc.image(logo, cx - r, cy - r, { width: 2 * r, height: 2 * r });
    doc.restore();
    return;
  }
  doc.circle(cx, cy, r).fill(metal(doc, cx - r, cy - r, 2 * r, 2 * r));
  const letter = kitText(monogramLetter(name), glyphCheck(doc, "display"), 1) || "M";
  setFont(doc, "display", r * 1.15);
  const h = doc.currentLineHeight();
  doc.fillColor(INK).text(letter, cx - r, cy - h / 2, {
    width: 2 * r,
    align: "center",
    lineBreak: false,
  });
}

function drawCode(doc: Doc, code: string, x: number, y: number, width: number, size: number) {
  setFont(doc, "body", size * 0.5)
    .fillColor(INK_2)
    .text("SHOP CODE", x, y, { width, align: "center", characterSpacing: 1.4 });
  setFont(doc, "bold", size)
    .fillColor(INK)
    .text(code, x, doc.y + 1, { width, align: "center", characterSpacing: size * 0.18 });
}

function drawQrCard(doc: Doc, url: string, x: number, y: number, size: number): void {
  const pad = 3 * MM;
  doc.roundedRect(x, y, size, size, 4 * MM).fill(WHITE);
  doc
    .roundedRect(x + 0.4, y + 0.4, size - 0.8, size - 0.8, 4 * MM)
    .lineWidth(0.8)
    .stroke(GOLD);
  drawQr(doc, url, x + pad, y + pad, size - 2 * pad);
}

/** One A5 portrait poster (trim origin at the bleed). */
function drawPoster(doc: Doc, input: KitInput, name: string): void {
  const ox = BLEED;
  const oy = BLEED;
  const frame = 7 * MM;
  doc
    .rect(0, 0, PAGE_PT.width, PAGE_PT.height)
    .fill(metal(doc, 0, 0, PAGE_PT.width, PAGE_PT.height));
  doc
    .roundedRect(ox + frame, oy + frame, TRIM_W - 2 * frame, TRIM_H - 2 * frame, 6 * MM)
    .fill(PEARL);
  doc
    .roundedRect(
      ox + frame + 2.5 * MM,
      oy + frame + 2.5 * MM,
      TRIM_W - 2 * frame - 5 * MM,
      TRIM_H - 2 * frame - 5 * MM,
      4.5 * MM,
    )
    .lineWidth(0.6)
    .stroke(GOLD);

  const left = ox + 16 * MM;
  const width = TRIM_W - 32 * MM;
  drawMark(doc, name, input.logoPng, ox + TRIM_W / 2, oy + 31 * MM, 11 * MM);

  const box = NAME_BOX.poster;
  const fit = fitText(doc, name, "display", box);
  setFont(doc, "display", fit.size)
    .fillColor(GOLD_DEEP)
    .text(name, left, oy + 45.5 * MM + (box.height - fit.height) / 2, { width, align: "center" });

  setFont(doc, "display", 21)
    .fillColor(INK)
    .text(KIT_HEADLINE, left, oy + 74 * MM, { width, align: "center" });

  const qr = 70 * MM;
  drawQrCard(doc, input.qrUrl, ox + (TRIM_W - qr) / 2, oy + 90 * MM, qr);
  drawCode(doc, input.shopCode, left, oy + 165 * MM, width, 17);

  setFont(doc, "body", 8.5)
    .fillColor(INK_2)
    .text(KIT_SUBLINE, left, oy + 183 * MM, { width, align: "center" });
}

/** One A6 landscape face of the table tent, drawn into the panel at (x, y). */
function drawTentFace(doc: Doc, input: KitInput, name: string, x: number, y: number): void {
  const w = TRIM_W;
  const h = TRIM_H / 2;
  const frame = 5 * MM;
  doc.roundedRect(x + frame, y + frame, w - 2 * frame, h - 2 * frame, 5 * MM).fill(PEARL);
  doc
    .roundedRect(
      x + frame + 2 * MM,
      y + frame + 2 * MM,
      w - 2 * frame - 4 * MM,
      h - 2 * frame - 4 * MM,
      3.5 * MM,
    )
    .lineWidth(0.5)
    .stroke(GOLD);

  const colX = x + 13 * MM;
  const colW = 72 * MM;
  drawMark(doc, name, input.logoPng, colX + colW / 2, y + 20 * MM, 7 * MM);

  const box = NAME_BOX.tent;
  const fit = fitText(doc, name, "display", box);
  setFont(doc, "display", fit.size)
    .fillColor(GOLD_DEEP)
    .text(name, colX, y + 29 * MM + (box.height - fit.height) / 2, {
      width: colW,
      align: "center",
    });
  setFont(doc, "display", 14)
    .fillColor(INK)
    .text(KIT_HEADLINE, colX, y + 53 * MM, { width: colW, align: "center" });
  drawCode(doc, input.shopCode, colX, y + 72 * MM, colW, 12);

  const qr = 52 * MM;
  drawQrCard(doc, input.qrUrl, x + w - 13 * MM - qr, y + (h - qr) / 2, qr);
}

function drawTent(doc: Doc, input: KitInput, name: string): void {
  doc
    .rect(0, 0, PAGE_PT.width, PAGE_PT.height)
    .fill(metal(doc, 0, 0, PAGE_PT.width, PAGE_PT.height));
  // Front face: the lower half of the trim. Back face: the upper half, turned 180° about its own centre.
  drawTentFace(doc, input, name, BLEED, BLEED + TRIM_H / 2);
  doc.save();
  doc.rotate(180, { origin: [BLEED + TRIM_W / 2, BLEED + TRIM_H / 4] });
  drawTentFace(doc, input, name, BLEED, BLEED);
  doc.restore();
}

/**
 * P2-14: a blank document with the kit's fonts registered and every option set explicitly, for the tag batch
 * sheet (tag-sheet-pdf.ts), so pdfkit is imported here only (ESLint keeps it to the PDF renderers).
 */
export function newPrintDoc(input: {
  size: [number, number];
  title: string;
  createdAt: Date;
}): Doc {
  const doc = new PDFDocument({
    size: input.size,
    margin: 0,
    pdfVersion: "1.7",
    compress: true,
    autoFirstPage: true,
    bufferPages: false,
    displayTitle: true,
    lang: "en-GB",
    tagged: false,
    font: null as unknown as string,
    info: {
      Title: input.title,
      Producer: "Moz Rewards",
      Creator: "Moz Rewards",
      CreationDate: input.createdAt,
      ModDate: input.createdAt,
    },
  });
  const fonts = kitFonts();
  doc.registerFont("display", fonts.display);
  doc.registerFont("body", fonts.body);
  doc.registerFont("bold", fonts.bold);
  return doc;
}

function newDoc(input: Pick<KitInput, "kind" | "createdAt">): Doc {
  // Every option set explicitly (SECURITY §14). `font: null`: no standard font is loaded, so none is written.
  const doc = new PDFDocument({
    size: [PAGE_PT.width, PAGE_PT.height],
    margin: 0,
    pdfVersion: "1.7",
    compress: true,
    autoFirstPage: true,
    bufferPages: false,
    displayTitle: true,
    lang: "en-GB",
    tagged: false,
    font: null as unknown as string,
    info: {
      Title: input.kind === "poster" ? "QR & NFC poster" : "QR & NFC table tent",
      Producer: "Moz Rewards",
      Creator: "Moz Rewards",
      CreationDate: input.createdAt,
      ModDate: input.createdAt,
    },
  });
  const fonts = kitFonts();
  doc.registerFont("display", fonts.display);
  doc.registerFont("body", fonts.body);
  doc.registerFont("bold", fonts.bold);
  return doc;
}

/** The shop name as a kit prints it (cleaned for the display font), and the size and height it is fitted to. */
export function fitShopName(kind: KitKind, shopName: string): FittedText & { text: string } {
  const doc = newDoc({ kind, createdAt: new Date(0) });
  const text = kitText(shopName, glyphCheck(doc, "display"), 80);
  return { text, ...fitText(doc, text, "display", NAME_BOX[kind]) };
}

/** Renders one kit PDF to bytes. */
export async function renderKitPdf(input: KitInput): Promise<Buffer> {
  const doc = newDoc(input);
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on("error", reject);
  });

  const box = doc.page.dictionary.data as Record<string, unknown>;
  box.BleedBox = [0, 0, PAGE_PT.width, PAGE_PT.height];
  box.TrimBox = [BLEED, BLEED, BLEED + TRIM_W, BLEED + TRIM_H];

  const name =
    kitText(input.shopName, glyphCheck(doc, "display"), 80) ||
    kitText(input.shopCode, glyphCheck(doc, "display"), 8);
  const code = kitText(input.shopCode, glyphCheck(doc, "bold"), 8);
  const ready = { ...input, shopCode: code };
  if (input.kind === "poster") drawPoster(doc, ready, name);
  else drawTent(doc, ready, name);

  doc.end();
  return done;
}
