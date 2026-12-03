import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";
import {
  BANNER_CHARSET,
  BANNER_FONT_FILES,
  type BannerFont,
} from "../../src/lib/offers/banner-charset";

/**
 * P3-04 step C: the banner fonts' tables, generated from `assets/fonts` (the kit's static OFL instances) with
 * fontkit. fontkit is reached through pdfkit (the same fontkit 2.0.4 pdfkit embeds fonts with), so no new
 * dependency (DECISIONS 4 Dec "P3-04 step C"). Only this generator and its staleness test load it: the app uses
 * the committed JSON (`src/lib/offers/banner-metrics.json` for layout, `banner-glyphs.json` for drawing).
 */

type Command = { command: string; args: number[] };
type Glyph = {
  advanceWidth: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  path: { commands: Command[] };
};
type Font = {
  unitsPerEm: number;
  hasGlyphForCodePoint(cp: number): boolean;
  glyphForCodePoint(cp: number): Glyph;
};
type Fontkit = { create(buf: Buffer): Font };

function fontkit(): Fontkit {
  const fromRepo = createRequire(import.meta.url);
  return createRequire(fromRepo.resolve("pdfkit"))("fontkit") as Fontkit;
}

export type FontMetrics = {
  unitsPerEm: number;
  /** Highest ink over the charset (font units, up). */
  ascent: number;
  /** Lowest ink over the charset (font units, positive down). */
  descent: number;
  /** Ink that reaches left of the pen / right of the advance, over the charset (font units, ≥ 0). */
  overhangLeft: number;
  overhangRight: number;
  /** Advance width of each charset character, in charset order (font units). */
  advances: number[];
};
export type BannerMetricsFile = { charset: string; fonts: Record<BannerFont, FontMetrics> };
export type BannerGlyphsFile = { charset: string; fonts: Record<BannerFont, string[]> };

const r = Math.round;

/** A glyph outline as SVG path data in font units, y flipped to point down, integer coordinates. */
function pathData(cmds: readonly Command[]): string {
  const out: string[] = [];
  for (const { command, args } of cmds) {
    const at = args.map((v, i) => r(i % 2 === 0 ? v : -v)).join(" ");
    if (command === "moveTo") out.push(`M${at}`);
    else if (command === "lineTo") out.push(`L${at}`);
    else if (command === "quadraticCurveTo") out.push(`Q${at}`);
    else if (command === "bezierCurveTo") out.push(`C${at}`);
    else if (command === "closePath") out.push("Z");
    else throw new Error(`unknown path command ${command}`);
  }
  return out.join("").replace(/ -/g, "-");
}

/** Every point of the outline, on-curve and control (their box holds the ink: a safe bound for layout). */
function controlBox(cmds: readonly Command[]): Glyph["bbox"] | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const { args } of cmds)
    args.forEach((v, i) => {
      (i % 2 === 0 ? xs : ys).push(v);
    });
  if (xs.length === 0) return null;
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

/**
 * Fraunces-Display's "+" lost its vertical bar's position when the static instance was cut (the stroke sits a
 * glyph-width to the right, KI-202). Its horizontal bar is right: the vertical one is that bar turned 90° about
 * its own centre. ("±" has the same fault and is left out of the charset.)
 */
function repairFrauncesPlus(cmds: readonly Command[]): Command[] {
  const close = cmds.findIndex((c) => c.command === "closePath");
  const bar = cmds.slice(0, close + 1);
  const box = controlBox(bar);
  if (!box || box.maxX - box.minX < 4 * (box.maxY - box.minY))
    throw new Error("Fraunces '+' no longer starts with its horizontal bar: re-check KI-202");
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const turned = bar.map(({ command, args }) => ({
    command,
    args: args.map((v, i) =>
      i % 2 === 0 ? cx - ((args[i + 1] ?? cy) - cy) : cy + ((args[i - 1] ?? cx) - cx),
    ),
  }));
  return [...bar, ...turned];
}

export function buildBannerTables(root = process.cwd()): {
  metrics: BannerMetricsFile;
  glyphs: BannerGlyphsFile;
} {
  const fk = fontkit();
  const chars = Array.from(BANNER_CHARSET);
  const metrics = {} as Record<BannerFont, FontMetrics>;
  const glyphs = {} as Record<BannerFont, string[]>;
  for (const [name, file] of Object.entries(BANNER_FONT_FILES) as [BannerFont, string][]) {
    const font = fk.create(readFileSync(join(root, "assets", "fonts", file)));
    let ascent = 0;
    let descent = 0;
    let overhangLeft = 0;
    let overhangRight = 0;
    const advances: number[] = [];
    const paths: string[] = [];
    for (const ch of chars) {
      const cp = ch.codePointAt(0) ?? 0;
      if (!font.hasGlyphForCodePoint(cp))
        throw new Error(`${file} has no glyph for U+${cp.toString(16)}`);
      const g = font.glyphForCodePoint(cp);
      const cmds =
        name === "display" && ch === "+" ? repairFrauncesPlus(g.path.commands) : g.path.commands;
      const advance = r(g.advanceWidth);
      advances.push(advance);
      paths.push(pathData(cmds));
      const box = controlBox(cmds);
      if (!box) continue;
      ascent = Math.max(ascent, Math.ceil(box.maxY));
      descent = Math.max(descent, Math.ceil(-box.minY));
      overhangLeft = Math.max(overhangLeft, Math.ceil(-box.minX));
      overhangRight = Math.max(overhangRight, Math.ceil(box.maxX - advance));
    }
    metrics[name] = {
      unitsPerEm: font.unitsPerEm,
      ascent,
      descent,
      overhangLeft,
      overhangRight,
      advances,
    };
    glyphs[name] = paths;
  }
  return {
    metrics: { charset: BANNER_CHARSET, fonts: metrics },
    glyphs: { charset: BANNER_CHARSET, fonts: glyphs },
  };
}

export const METRICS_PATH = "src/lib/offers/banner-metrics.json";
export const GLYPHS_PATH = "src/lib/offers/banner-glyphs.json";

/** The files' committed text: Prettier's JSON (so `format:check` passes and a diff stays readable). */
export async function serialise(data: unknown, path: string): Promise<string> {
  const options = await resolveConfig(path);
  return format(JSON.stringify(data), { ...options, parser: "json", filepath: path });
}
