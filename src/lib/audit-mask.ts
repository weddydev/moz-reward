import { auditEntry } from "./audit-catalog";

/**
 * Read-time masking of audit meta (P2-15 plan §3, design check MEDIUM 2). Audit rows are permanent and their meta was
 * scrubbed at write (emails, phone numbers, tokens, sensitive keys); the reader scrubs it again (the caller passes
 * the same scrubber) and then treats the catalogue's `freeText` keys, the text a person typed (e.g. a shop
 * suspension's reason), more strictly:
 *   - viewer: UK postcodes → `[postcode]`, member IDs → `[member id]`, the row's known names (its actor and its
 *     entity user) → `[name]`, and any run of two or more capitalised words (a name typed by hand) → `[name]`.
 *     Over-masking is the safe direction.
 *   - export: each free-text value becomes `[free text, n chars]`; the CSV never carries typed text.
 */

const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;
/** Member IDs (6 of the code alphabet, maybe as `XXX-XXX`): with a digit in any case, all letters in capitals. */
const MEMBER_ID_DIGIT =
  /\b(?=[2-9A-HJKMNP-TV-Z-]*\d)[2-9A-HJKMNP-TV-Z]{3}-?[2-9A-HJKMNP-TV-Z]{3}\b/gi;
const MEMBER_ID_CAPS = /\b[A-HJKMNP-TV-Z]{3}-?[A-HJKMNP-TV-Z]{3}\b/g;
const NAME_RUN = /\b\p{Lu}[\p{Ll}'’-]+(?:\s+\p{Lu}[\p{Ll}'’-]+)+/gu;

/** Every occurrence of `needle`, ignoring case, replaced (no RegExp built from data). */
function replaceAllIgnoringCase(text: string, needle: string, by: string): string {
  const hay = text.toLowerCase();
  const low = needle.toLowerCase();
  // Lower-casing changed a length (rare letters such as "İ"): fall back to the exact spelling.
  if (hay.length !== text.length || low.length !== needle.length)
    return text.split(needle).join(by);
  let out = "";
  let from = 0;
  for (let at = hay.indexOf(low); at !== -1; at = hay.indexOf(low, from)) {
    out += text.slice(from, at) + by;
    from = at + low.length;
  }
  return out + text.slice(from);
}

/** Masks one typed text for the viewer. `names` are the row's known display names. */
export function maskFreeText(text: string, names: readonly string[] = []): string {
  let out = text;
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed.length >= 2) out = replaceAllIgnoringCase(out, trimmed, "[name]");
  }
  return out
    .replace(POSTCODE, "[postcode]")
    .replace(MEMBER_ID_DIGIT, "[member id]")
    .replace(MEMBER_ID_CAPS, "[member id]")
    .replace(NAME_RUN, "[name]");
}

/** The export's stand-in for a typed text. */
export const freeTextPlaceholder = (value: unknown): string =>
  `[free text, ${String(typeof value === "string" ? Array.from(value).length : 0)} chars]`;

type Scrub = (value: unknown) => unknown;

function withFreeText(
  action: string,
  meta: unknown,
  scrub: Scrub,
  replace: (value: unknown) => unknown,
): Record<string, unknown> {
  const scrubbed = scrub(meta ?? {});
  if (scrubbed === null || typeof scrubbed !== "object" || Array.isArray(scrubbed)) {
    return { value: scrubbed };
  }
  const keys = new Set(auditEntry(action).freeText);
  return Object.fromEntries(
    Object.entries(scrubbed).map(([k, v]) => [k, keys.has(k) ? replace(v) : v]),
  );
}

/** The meta the viewer shows: scrubbed again, free text masked. */
export function viewerAuditMeta(
  action: string,
  meta: unknown,
  scrub: Scrub,
  names: readonly string[],
): Record<string, unknown> {
  return withFreeText(action, meta, scrub, (v) =>
    typeof v === "string" ? maskFreeText(v, names) : v,
  );
}

/** The meta the CSV export carries: scrubbed again, free text replaced by its placeholder. */
export function exportAuditMeta(
  action: string,
  meta: unknown,
  scrub: Scrub,
): Record<string, unknown> {
  return withFreeText(action, meta, scrub, (v) =>
    v === null || v === undefined ? v : freeTextPlaceholder(v),
  );
}
