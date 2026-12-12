import { hasHiddenChar, linkLike } from "@/lib/broadcast-text";
import {
  BANNER_SUGGESTED_HEADLINE_MAX,
  BANNER_TEMPLATE_NAME_MAX,
  CHIP_NUDGE_MESSAGE,
  nudges,
} from "@/lib/content-settings";
import { CHIP_LABEL_MAX, CHIPS_ACTIVE_MAX } from "@/lib/feedback";
import { GAME_LIMITS, type GamePlatformSettings } from "@/lib/game/rewards";
import { normalise } from "@/lib/moderation/normalise";
import { unsupportedChars, unsupportedMessage } from "@/lib/offers/banner-charset";

/**
 * The Content settings editor cards' form rules (P4-09 plan §5): the same bounds as each key's schema in
 * `src/lib/content-settings.ts` (and the server's re-check), in words a person can act on, per row or per line. The
 * server stays the authority: whatever passes here is parsed again there.
 */

const whole = new Intl.NumberFormat("en-GB");
const n = (x: number): string => whole.format(x);

/** "1,000 of 2,000". */
export const countText = (count: number, max: number): string => `${n(count)} of ${n(max)}`;

export type PhraseLine = { text: string; line: number };

/** The textarea's phrases: one per line, trimmed, blank lines left out; `line` is the textarea's own line number. */
export const phraseLines = (text: string): PhraseLine[] =>
  text
    .split("\n")
    .map((raw, i) => ({ text: raw.trim(), line: i + 1 }))
    .filter((p) => p.text !== "");

/**
 * Why a phrase list can't be saved, first the count, then line by line: too long, nothing left once normalised, or
 * the same as an earlier line once normalised ("v4pe" and "Vape" are one term). Empty: no problem.
 */
export function phraseListErrors(
  lines: readonly PhraseLine[],
  { max, maxLength }: { max: number; maxLength: number },
): string[] {
  const errors: string[] = [];
  if (lines.length > max) errors.push(`Up to ${n(max)} lines: this has ${n(lines.length)}.`);
  const seen = new Map<string, PhraseLine>();
  for (const p of lines) {
    if (p.text.length > maxLength) {
      errors.push(`Line ${String(p.line)}: up to ${String(maxLength)} characters.`);
      continue;
    }
    const key = normalise(p.text);
    if (key === "") {
      errors.push(`Line ${String(p.line)}: "${p.text}" has no letters or numbers to match.`);
      continue;
    }
    const first = seen.get(key);
    if (first) {
      errors.push(
        `Line ${String(p.line)}: "${p.text}" is the same as line ${String(first.line)} ("${first.text}") once normalised.`,
      );
      continue;
    }
    seen.set(key, p);
  }
  return errors;
}

export type RowErrors = { rows: (string | undefined)[]; form: string | undefined };

/** A one-line label's control, bidi or zero-width character (P4-C close, security L1/L3; the schema refuses it too). */
const HIDDEN_MESSAGE = "Remove the hidden or control character.";
/** A chip label that reads as a link (security L1; it would flow into a Google review draft). */
const LINK_MESSAGE = "No links, web or email addresses.";

const CATEGORY_LABEL_MAX = 40;
const CATEGORIES_MAX = 30;

/** Categories: a name each (≤ 40), at least one, at most 30. */
export function categoryErrors(rows: readonly { label: string }[]): RowErrors {
  return {
    rows: rows.map(({ label }) => {
      const t = label.trim();
      if (t === "") return "Enter a name.";
      if (t.length > CATEGORY_LABEL_MAX) return `Up to ${String(CATEGORY_LABEL_MAX)} characters.`;
      if (hasHiddenChar(t)) return HIDDEN_MESSAGE;
      return undefined;
    }),
    form:
      rows.length === 0
        ? "Keep at least one category."
        : rows.length > CATEGORIES_MAX
          ? `Up to ${String(CATEGORIES_MAX)} categories.`
          : undefined,
  };
}

const SLUG_MAX = 40;

/**
 * A new category's slug (listings store it; it never changes after): the name as lower-case words joined by "_", a
 * letter first, ≤ 40, with "_2", "_3"… past the slugs already in the list.
 */
export function newCategorySlug(label: string, taken: ReadonlySet<string>): string {
  const words = label
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+|_+$/g, "");
  const base = words || "category";
  const cut = (s: string, max: number): string => s.slice(0, max).replace(/_+$/, "");
  let slug = cut(base, SLUG_MAX);
  for (let i = 2; taken.has(slug); i++) {
    const suffix = `_${String(i)}`;
    slug = cut(base, SLUG_MAX - suffix.length) + suffix;
  }
  return slug;
}

/** Chips: a phrase each (≤ 30), plain (no hidden character, no link), unique in any case, never nudging (NOTE 14), 1 to 20. */
export function chipErrors(rows: readonly { label: string }[]): RowErrors {
  const seen = new Set<string>();
  return {
    rows: rows.map(({ label }) => {
      const t = label.trim();
      if (t === "") return "Enter a phrase.";
      if (t.length > CHIP_LABEL_MAX) return `Up to ${String(CHIP_LABEL_MAX)} characters.`;
      if (hasHiddenChar(t)) return HIDDEN_MESSAGE;
      if (linkLike(t)) return LINK_MESSAGE;
      if (nudges(t)) return CHIP_NUDGE_MESSAGE;
      const key = t.toLowerCase();
      if (seen.has(key)) return "Another chip already says this.";
      seen.add(key);
      return undefined;
    }),
    form:
      rows.length === 0
        ? "Keep at least one chip."
        : rows.length > CHIPS_ACTIVE_MAX
          ? `Up to ${String(CHIPS_ACTIVE_MAX)} chips.`
          : undefined,
  };
}

export type BannerTextFieldErrors = { name?: string; headline?: string };

/** Each template's tile name (≤ 24) and suggested headline (≤ 60, only characters the banner font draws). */
export function bannerTextErrors(
  texts: Readonly<Record<string, { name: string; headline: string }>>,
): Record<string, BannerTextFieldErrors> {
  const out: Record<string, BannerTextFieldErrors> = {};
  for (const [id, { name, headline }] of Object.entries(texts)) {
    const e: BannerTextFieldErrors = {};
    const nm = name.trim();
    if (nm === "") e.name = "Enter a name.";
    else if (nm.length > BANNER_TEMPLATE_NAME_MAX)
      e.name = `Up to ${String(BANNER_TEMPLATE_NAME_MAX)} characters.`;
    else if (hasHiddenChar(nm)) e.name = HIDDEN_MESSAGE;
    const hl = headline.trim();
    const bad = unsupportedChars(hl);
    if (hl === "") e.headline = "Enter a headline.";
    else if (hl.length > BANNER_SUGGESTED_HEADLINE_MAX)
      e.headline = `Up to ${String(BANNER_SUGGESTED_HEADLINE_MAX)} characters.`;
    else if (bad.length > 0) e.headline = unsupportedMessage(bad);
    if (e.name || e.headline) out[id] = e;
  }
  return out;
}

export type GameField = keyof GamePlatformSettings;
export const GAME_FIELD_BOUNDS: Readonly<Record<GameField, { min: number; max: number }>> = {
  eligiblePlaysPerDay: GAME_LIMITS.eligiblePlaysPerDay,
  bonusMaxGold: GAME_LIMITS.bonusMaxGold,
  thresholdMin: GAME_LIMITS.threshold,
  thresholdMax: GAME_LIMITS.threshold,
};

/** The four game numbers from their fields: whole, inside the static bounds, the highest threshold ≥ the lowest. */
export function parseGameFields(fields: Readonly<Record<GameField, string>>): {
  value?: GamePlatformSettings;
  errors: Partial<Record<GameField, string>>;
} {
  const errors: Partial<Record<GameField, string>> = {};
  const value: Partial<GamePlatformSettings> = {};
  for (const key of Object.keys(GAME_FIELD_BOUNDS) as GameField[]) {
    const { min, max } = GAME_FIELD_BOUNDS[key];
    const text = fields[key].trim();
    const num = /^\d{1,7}$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(num) || num < min || num > max) {
      errors[key] = `Enter a whole number from ${n(min)} to ${n(max)}.`;
    } else {
      value[key] = num;
    }
  }
  if (
    value.thresholdMin !== undefined &&
    value.thresholdMax !== undefined &&
    value.thresholdMax < value.thresholdMin
  ) {
    errors.thresholdMax = "The highest threshold can't be below the lowest.";
  }
  if (Object.keys(errors).length > 0) return { errors };
  return { value: value as GamePlatformSettings, errors };
}

/** The list with item `i` moved one place up (-1) or down (+1); unchanged at either end. */
export function moveItem<T>(list: readonly T[], i: number, delta: -1 | 1): T[] {
  const j = i + delta;
  const next = [...list];
  if (j < 0 || j >= list.length) return next;
  [next[i], next[j]] = [next[j] as T, next[i] as T];
  return next;
}
