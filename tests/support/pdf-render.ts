import { inflateSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
import jsQR from "jsqr";
import type * as PdfJsModule from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * Test-only PDF rasteriser (P2-06): renders a page with pdf.js onto a @napi-rs/canvas, so a test can look at
 * the printed result (decode its QR, read pixels) rather than the drawing commands. Dev dependencies only.
 */
export type Raster = { width: number; height: number; data: Uint8ClampedArray };

type PdfJs = typeof PdfJsModule;
let pdfjs: Promise<PdfJs> | null = null;
const load = (): Promise<PdfJs> => (pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

export type PdfPageInfo = {
  /** [x0, y0, x1, y1] in points. */
  view: number[];
  fonts: { name: string; embedded: boolean }[];
};

/** Opens the document, renders page `pageNumber` at `scale` (1 = 72 dpi) and lists the page's fonts. */
export async function renderPdfPage(
  bytes: Buffer,
  { scale = 2, pageNumber = 1 }: { scale?: number; pageNumber?: number } = {},
): Promise<{ raster: Raster; info: PdfPageInfo; pageCount: number }> {
  const { getDocument, OPS } = await load();
  const task = getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    await page.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise;
    const ops = await page.getOperatorList();
    const fontIds = new Set<string>();
    ops.fnArray.forEach((fn, i) => {
      if (fn === OPS.setFont) fontIds.add(String((ops.argsArray[i] as unknown[])[0]));
    });
    const fonts = [...fontIds].map((id) => {
      const f = page.commonObjs.get(id) as { name: string; missingFile?: boolean };
      return { name: f.name, embedded: f.missingFile !== true };
    });
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return {
      raster: { width: image.width, height: image.height, data: image.data },
      info: { view: page.view, fonts },
      pageCount: doc.numPages,
    };
  } finally {
    await task.destroy();
  }
}

/** The text drawn on page 1, from the PDF's text layer (embedded fonts carry ToUnicode maps). */
export async function pdfPageText(bytes: Buffer): Promise<string> {
  const { getDocument } = await load();
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const content = await page.getTextContent();
    return content.items.map((i) => ("str" in i ? i.str : "")).join(" ");
  } finally {
    await task.destroy();
  }
}

/** The raster's region [x, y, w, h] (pixels) as its own raster. */
export function crop(r: Raster, [x, y, w, h]: [number, number, number, number]): Raster {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    const from = ((y + row) * r.width + x) * 4;
    data.set(r.data.subarray(from, from + w * 4), row * w * 4);
  }
  return { width: w, height: h, data };
}

/** The text of the one QR code in the raster, or null. */
export function decodeQr(r: Raster): string | null {
  return jsQR(r.data, r.width, r.height, { inversionAttempts: "dontInvert" })?.data ?? null;
}

/** The raster as a PNG (for inspecting a render by eye). */
export function rasterPng(r: Raster): Buffer {
  const canvas = createCanvas(r.width, r.height);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(r.width, r.height);
  image.data.set(r.data);
  ctx.putImageData(image, 0, 0);
  return canvas.toBuffer("image/png");
}

/**
 * A pdfkit file's objects with its page streams unpacked (what is drawn and where), for comparing with a stored
 * hash: the packed bytes themselves depend on the machine's zlib. Lengths and offsets are left out for that reason.
 */
export function pdfContent(pdf: Buffer): string {
  const raw = pdf.toString("latin1");
  const body = raw.slice(0, raw.lastIndexOf("\nxref"));
  return body
    .replace(/stream\n([\s\S]*?)\nendstream/g, (whole, data: string) => {
      const bytes = Buffer.from(data, "latin1");
      return bytes[0] === 0x78 ? inflateSync(bytes).toString("latin1") : whole;
    })
    .replace(/\/Length \d+/g, "");
}
