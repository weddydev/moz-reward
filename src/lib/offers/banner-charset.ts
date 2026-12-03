/**
 * The characters a banner can show (P3-04 step C, plan §4): what all three bundled fonts draw. Printable ASCII,
 * the Latin-1 letters and signs (£, accents, ½, ©) and the typographic quotes, dashes, ellipsis, euro and bullet.
 * Anything else (an emoji, a CJK character) is refused with a friendly message: the image could not show it.
 * Left out: the soft hyphen (invisible) and "±" (broken in the Fraunces instance, KI-202).
 * Client-safe.
 */

const range = (from: number, to: number, skip: readonly number[] = []): string =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((cp) => !skip.includes(cp))
    .map((cp) => String.fromCodePoint(cp))
    .join("");

/** Charset order is the order of every table in `banner-metrics.json` / `banner-glyphs.json`. */
export const BANNER_CHARSET = range(0x20, 0x7e) + range(0xa1, 0xff, [0xad, 0xb1]) + "‘’“”–—…€•";

/** The fonts (static OFL instances in `assets/fonts`, the print kit's): DESIGN §4 display, headline, body. */
export const BANNER_FONT_FILES = {
  display: "Fraunces-Display.ttf",
  headline: "Manrope-ExtraBold.ttf",
  body: "Manrope-Medium.ttf",
} as const;
export type BannerFont = keyof typeof BANNER_FONT_FILES;

const INDEX: ReadonlyMap<string, number> = new Map(
  Array.from(BANNER_CHARSET).map((ch, i) => [ch, i]),
);

/** The character's position in the tables, or -1 when the banner can't show it. */
export const charIndex = (ch: string): number => INDEX.get(ch) ?? -1;

/**
 * Text as a banner shows it: NFC (a decomposed "é" becomes one character), every run of whitespace (tabs, line
 * breaks, no-break spaces) one space, trimmed.
 */
export const normaliseBannerText = (s: string): string =>
  s.normalize("NFC").replace(/\s+/gu, " ").trim();

/** The distinct characters of `s` the banner can't show, in order of first use. */
export function unsupportedChars(s: string): string[] {
  const out: string[] = [];
  for (const ch of s) if (charIndex(ch) < 0 && !out.includes(ch)) out.push(ch);
  return out;
}

/** The friendly refusal: "The banner can't show ☕: use letters, numbers and punctuation." (plan §4). */
export const unsupportedMessage = (chars: readonly string[]): string =>
  `The banner can't show ${chars.slice(0, 3).join(" ")}: use letters, numbers and punctuation.`;
