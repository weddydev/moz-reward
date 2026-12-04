import { type BannerFont, charIndex } from "./banner-charset";
import METRICS from "./banner-metrics.json";
import type { BannerAlign, BannerAnchor, Rect } from "./banner-templates";

/**
 * The banner text layout (P3-04 step C, plan §4): pure and client-safe, so the builder's live preview and the
 * worker's render place every line at the same spot. Widths come from the committed advance tables
 * (`banner-metrics.json`, generated from `assets/fonts` by `scripts/banner-metrics.ts`), with no kerning and no
 * ligatures. The box it returns is a bound on the ink (the charset's tallest accent and deepest descender, and its
 * widest side bearings), so "the box is inside the zone" means no glyph can leave the zone.
 *
 * Auto-fit: the headline goes from 112 px down to 56 px in 4 px steps on at most 2 lines, the subtext from 44 px
 * to 28 px on at most 3; the largest headline (then the largest subtext) that fits wins. Still too long at the
 * smallest size: the last line ends in "…".
 */

export type BannerStyle = "display" | "headline";

export const HEADLINE_SIZES = [112, 108, 104, 100, 96, 92, 88, 84, 80, 76, 72, 68, 64, 60, 56];
export const SUBTEXT_SIZES = [44, 40, 36, 32, 28];
export const HEADLINE_MAX_LINES = 2;
export const SUBTEXT_MAX_LINES = 3;
/** Baseline to baseline, as a multiple of the size. */
const HEADLINE_PITCH = 1.06;
const SUBTEXT_PITCH = 1.32;
/** Headline's last baseline to the subtext's first: this × the headline size + one subtext size. */
const BLOCK_GAP = 0.3;
const ELLIPSIS = "…";

export type FontTable = {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  overhangLeft: number;
  overhangRight: number;
  advances: number[];
};
const FONTS = METRICS.fonts as Record<BannerFont, FontTable>;

export const fontFor = (style: BannerStyle): BannerFont =>
  style === "display" ? "display" : "headline";

export const unitsPerEm = (font: BannerFont): number => FONTS[font].unitsPerEm;

/** Advance of the charset's `index`-th character at `size` px (the renderer moves its pen by exactly this). */
export const advanceOf = (font: BannerFont, index: number, size: number): number =>
  ((FONTS[font].advances[index] ?? 0) * size) / FONTS[font].unitsPerEm;

/** Width of `text` at `size` px (characters the banner can't show measure 0: the form refuses them first). */
export function textWidth(text: string, font: BannerFont, size: number): number {
  const f = FONTS[font];
  let units = 0;
  for (const ch of text) {
    const i = charIndex(ch);
    if (i >= 0) units += f.advances[i] ?? 0;
  }
  return (units * size) / f.unitsPerEm;
}

const em = (font: BannerFont, size: number, units: number): number =>
  (units * size) / FONTS[font].unitsPerEm;

/** The width text may take at `size` so its ink (side bearings included) stays inside `w`. */
const usableWidth = (font: BannerFont, size: number, w: number): number =>
  w - em(font, size, FONTS[font].overhangLeft + FONTS[font].overhangRight);

type Wrapped = { lines: string[]; fits: boolean };

/** Greedy word wrap; a word wider than the line is broken between characters (and then doesn't "fit"). */
function wrap(
  text: string,
  font: BannerFont,
  size: number,
  maxW: number,
  maxLines: number,
): Wrapped {
  const lines: string[] = [];
  let broke = false;
  let cur = "";
  for (const word of text.split(" ").filter(Boolean)) {
    const cand = cur ? `${cur} ${word}` : word;
    if (textWidth(cand, font, size) <= maxW) {
      cur = cand;
      continue;
    }
    if (cur) lines.push(cur);
    cur = "";
    if (textWidth(word, font, size) <= maxW) {
      cur = word;
      continue;
    }
    broke = true;
    for (const ch of word) {
      if (cur && textWidth(cur + ch, font, size) > maxW) {
        lines.push(cur);
        cur = "";
      }
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  return { lines, fits: !broke && lines.length <= maxLines };
}

/** The first `maxLines` lines, the last one ending in "…" (shortened until it fits) when text was cut. */
function truncate(
  w: Wrapped,
  font: BannerFont,
  size: number,
  maxW: number,
  maxLines: number,
): string[] {
  if (w.lines.length <= maxLines) return w.lines;
  const kept = w.lines.slice(0, maxLines);
  let last = Array.from(kept[maxLines - 1] ?? "");
  const withDots = () => `${last.join("").trimEnd()}${ELLIPSIS}`;
  while (last.length > 0 && textWidth(withDots(), font, size) > maxW) last = last.slice(0, -1);
  kept[maxLines - 1] = withDots();
  return kept;
}

export type BannerLine = {
  text: string;
  font: BannerFont;
  size: number;
  /** Pen position of the first character (canvas px). */
  x: number;
  baseline: number;
  /** Advance width of the line. */
  width: number;
};

export type BannerLayout = {
  lines: BannerLine[];
  /** Bound on every line's ink. */
  box: Rect;
  headlineSize: number;
  subtextSize: number | null;
  truncated: boolean;
};

export type BannerTextInput = {
  headline: string;
  subtext: string;
  style: BannerStyle;
  align: BannerAlign;
};

type Block = { font: BannerFont; size: number; lines: string[]; pitch: number };

/** Height of the stacked blocks from the first line's top ink bound to the last line's bottom ink bound. */
function stack(head: Block, sub: Block | null): { baselines: number[][]; height: number } {
  const first = em(head.font, head.size, FONTS[head.font].ascent);
  const hb = head.lines.map((_, i) => first + i * head.pitch);
  const lastHead = hb[hb.length - 1] ?? first;
  if (!sub || sub.lines.length === 0) {
    return {
      baselines: [hb, []],
      height: lastHead + em(head.font, head.size, FONTS[head.font].descent),
    };
  }
  const subFirst = lastHead + BLOCK_GAP * head.size + sub.size;
  const sb = sub.lines.map((_, i) => subFirst + i * sub.pitch);
  const lastSub = sb[sb.length - 1] ?? subFirst;
  return { baselines: [hb, sb], height: lastSub + em(sub.font, sub.size, FONTS[sub.font].descent) };
}

type Choice = { head: Block; sub: Block | null; truncated: boolean };

function choose(input: BannerTextInput, zone: Rect): Choice {
  const hFont = fontFor(input.style);
  const sFont: BannerFont = "body";
  const headAt = (size: number, cut: boolean): Block | null => {
    const maxW = usableWidth(hFont, size, zone.w);
    const w = wrap(input.headline, hFont, size, maxW, HEADLINE_MAX_LINES);
    if (!w.fits && !cut) return null;
    const lines = w.fits ? w.lines : truncate(w, hFont, size, maxW, HEADLINE_MAX_LINES);
    return { font: hFont, size, lines, pitch: HEADLINE_PITCH * size };
  };
  const subAt = (size: number, cut: boolean): Block | null => {
    const maxW = usableWidth(sFont, size, zone.w);
    const w = wrap(input.subtext, sFont, size, maxW, SUBTEXT_MAX_LINES);
    if (!w.fits && !cut) return null;
    const lines = w.fits ? w.lines : truncate(w, sFont, size, maxW, SUBTEXT_MAX_LINES);
    return { font: sFont, size, lines, pitch: SUBTEXT_PITCH * size };
  };
  const hasSub = input.subtext.length > 0;
  const fitsZone = (head: Block, sub: Block | null) => stack(head, sub).height <= zone.h;
  const minH = HEADLINE_SIZES[HEADLINE_SIZES.length - 1] ?? 56;
  const minS = SUBTEXT_SIZES[SUBTEXT_SIZES.length - 1] ?? 28;

  // Pass 1: everything fits, no "…".
  for (const hs of HEADLINE_SIZES) {
    const head = headAt(hs, false);
    if (!head) continue;
    if (!hasSub) {
      if (fitsZone(head, null)) return { head, sub: null, truncated: false };
      continue;
    }
    for (const ss of SUBTEXT_SIZES) {
      const sub = subAt(ss, false);
      if (sub && fitsZone(head, sub)) return { head, sub, truncated: false };
    }
  }
  // Pass 2: the subtext at its smallest, cut with "…" (the headline still whole if it can be).
  for (const hs of HEADLINE_SIZES) {
    const head = headAt(hs, hs === minH);
    if (!head) continue;
    const sub = hasSub ? subAt(minS, true) : null;
    if (fitsZone(head, sub)) return { head, sub, truncated: true };
  }
  // Every template's zone holds two headline and three subtext lines at the smallest sizes (unit test).
  const head = headAt(minH, true);
  if (!head) throw new Error("unreachable: a cut headline always lays out");
  return { head, sub: hasSub ? subAt(minS, true) : null, truncated: true };
}

/** Lays the headline and subtext out in `zone` (anchored and aligned as given). */
export function layoutBanner(
  input: BannerTextInput,
  zone: Rect,
  anchor: BannerAnchor,
): BannerLayout {
  const { head, sub, truncated } = choose(input, zone);
  const { baselines, height } = stack(head, sub);
  const top =
    anchor === "top"
      ? zone.y
      : anchor === "bottom"
        ? zone.y + zone.h - height
        : zone.y + (zone.h - height) / 2;
  const lines: BannerLine[] = [];
  let left = Infinity;
  let right = -Infinity;
  const place = (block: Block, bl: number[]) => {
    const f = FONTS[block.font];
    const padL = em(block.font, block.size, f.overhangLeft);
    const inner = usableWidth(block.font, block.size, zone.w);
    block.lines.forEach((text, i) => {
      const width = textWidth(text, block.font, block.size);
      const offset =
        input.align === "left" ? 0 : input.align === "right" ? inner - width : (inner - width) / 2;
      const x = zone.x + padL + offset;
      lines.push({
        text,
        font: block.font,
        size: block.size,
        x,
        baseline: top + (bl[i] ?? 0),
        width,
      });
      left = Math.min(left, x - padL);
      right = Math.max(right, x + width + em(block.font, block.size, f.overhangRight));
    });
  };
  place(head, baselines[0] ?? []);
  if (sub) place(sub, baselines[1] ?? []);
  return {
    lines,
    box: { x: left, y: top, w: right - left, h: height },
    headlineSize: head.size,
    subtextSize: sub ? sub.size : null,
    truncated,
  };
}
