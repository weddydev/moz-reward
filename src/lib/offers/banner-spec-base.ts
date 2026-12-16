import { normaliseBannerText, unsupportedChars, unsupportedMessage } from "./banner-charset";
import {
  BANNER_TEMPLATE_IDS,
  bannerTemplate,
  type BannerAlign,
  type BannerTemplateId,
} from "./banner-templates";
import { codePoints } from "./rules";
import type { BannerStyle } from "./banner-layout";

/**
 * The banner spec's rules without zod (P5-08 step D): the browser's builder checks a banner as you type with
 * `parseBannerSpec`, and the server's `BANNER_SPEC` (`./banner-spec`, zod, the real check) shares the text rule
 * below. `banner-spec.test.ts` proves both give the same verdict, output and messages, so zod (31 KB gzip) stays out
 * of the dashboard's offer editor, announcements and suggestions (`src/lib/client-bundle.guard.test.ts`).
 */
export const BANNER_LIMITS = { headline: 60, subtext: 300 } as const;
export const BANNER_STYLES = ["display", "headline"] as const satisfies readonly BannerStyle[];
export const BANNER_ALIGNS = ["left", "center", "right"] as const satisfies readonly BannerAlign[];
export const COLOUR_NOT_IN_TEMPLATE = "Choose one of this template's colours." as const;
/** The longest raw text taken before normalising (4 bytes a code point at most). */
export const bannerRawMax = (max: number): number => max * 4;
export const COLOUR_RAW_MAX = 40;

export type BannerSpec = {
  template: BannerTemplateId;
  headline: string;
  subtext: string;
  style: (typeof BANNER_STYLES)[number];
  align: (typeof BANNER_ALIGNS)[number];
  colour: string;
};
const FIELDS = ["template", "headline", "subtext", "style", "align", "colour"] as const;
type Field = (typeof FIELDS)[number];

/** A normalised banner text's problems, in the order they are reported (empty when it is fine). */
export function bannerTextIssues(s: string, max: number, required: boolean): string[] {
  const out: string[] = [];
  if (required && s.length === 0) out.push("Add a headline.");
  if (codePoints(s) > max) out.push(`Use ${String(max)} characters or fewer.`);
  const bad = unsupportedChars(s);
  if (bad.length > 0) out.push(unsupportedMessage(bad));
  return out;
}

export type BannerIssue = { field: Field | null; message: string };
export type BannerCheck = { ok: true; spec: BannerSpec } | { ok: false; issues: BannerIssue[] };

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

/**
 * `BANNER_SPEC.safeParse` without zod: the same verdict and output, and the same messages for every rule a person
 * can break in the builder (the text rules and the colour). A wrong type or option has its own short message (the
 * builder can't produce one).
 */
export function parseBannerSpec(input: unknown): BannerCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return { ok: false, issues: [{ field: null, message: "Invalid banner." }] };
  const v = input as Record<string, unknown>;
  const issues: BannerIssue[] = [];
  // A wrong type or option stops the check before the colour rule, as zod's does; a text or key problem doesn't.
  let stopped = false;
  const text = (field: "headline" | "subtext", required: boolean): string => {
    const raw = v[field];
    const max = BANNER_LIMITS[field];
    if (typeof raw !== "string") {
      issues.push({ field, message: "Enter some text." });
      stopped = true;
      return "";
    }
    if (raw.length > bannerRawMax(max)) {
      issues.push({ field, message: `Use ${String(max)} characters or fewer.` });
      return "";
    }
    const s = normaliseBannerText(raw);
    for (const message of bannerTextIssues(s, max, required)) issues.push({ field, message });
    return s;
  };
  const option = (field: Field, list: readonly string[], message: string): void => {
    if (isOneOf(list, v[field])) return;
    issues.push({ field, message });
    stopped = true;
  };
  option("template", BANNER_TEMPLATE_IDS, "Choose a template.");
  const headline = text("headline", true);
  const subtext = text("subtext", false);
  option("style", BANNER_STYLES, "Choose a style.");
  option("align", BANNER_ALIGNS, "Choose an alignment.");
  if (typeof v.colour !== "string") {
    issues.push({ field: "colour", message: COLOUR_NOT_IN_TEMPLATE });
    stopped = true;
  } else if (v.colour.length > COLOUR_RAW_MAX) {
    issues.push({ field: "colour", message: COLOUR_NOT_IN_TEMPLATE });
  }
  if (Object.keys(v).some((k) => !(FIELDS as readonly string[]).includes(k)))
    issues.push({ field: null, message: "Invalid banner." });
  if (stopped) return { ok: false, issues };
  const spec = {
    template: v.template,
    headline,
    subtext,
    style: v.style,
    align: v.align,
    colour: v.colour,
  } as BannerSpec;
  if (!bannerTemplate(spec.template).colours.some((c) => c.id === spec.colour))
    issues.push({ field: "colour", message: COLOUR_NOT_IN_TEMPLATE });
  return issues.length > 0 ? { ok: false, issues } : { ok: true, spec };
}
