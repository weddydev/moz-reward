/**
 * Content settings keys (PRODUCT §15 "Content settings"; P4-01 creates the store's read API, P4-04 adds the moderation
 * keys, P4-09 the admin editor). One zod schema per key and a seeded default; a stored value that fails its schema is
 * never used (the default is), so a bad edit can't break a page. Client-safe: no server imports.
 */
import { z } from "zod";
import { hasHiddenChar, linkLike } from "./broadcast-text";
import {
  CHIP_ID,
  CHIP_LABEL_MAX,
  CHIPS_ACTIVE_MAX,
  CHIPS_RESERVED_MAX,
  CHIPS_TOTAL_MAX,
  FEEDBACK_CHIPS,
  type ReviewChip,
} from "./feedback";
import {
  ALLOWED_KEYWORD_EXCEPTIONS_DEFAULT,
  PROHIBITED_KEYWORDS_DEFAULT,
} from "./moderation/default-terms";
import { normalise } from "./moderation/normalise";
import { unsupportedChars } from "./offers/banner-charset";

const slug = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** Refused in every one-line label (P4-C close, security L1/L3). */
const visibleOnly = (s: string): boolean => !hasHiddenChar(s);
const label = z.string().trim().min(1).max(40).refine(visibleOnly, "a hidden or control character");

const categories = z
  .array(z.object({ slug, label }).strict())
  .min(1)
  .max(30)
  .refine((list) => new Set(list.map((c) => c.slug)).size === list.length);

export type MarketplaceCategory = z.output<typeof categories>[number];

/** PRODUCT §13's 10 categories, in its order. */
export const MARKETPLACE_CATEGORIES_DEFAULT: readonly MarketplaceCategory[] = [
  { slug: "electronics", label: "Electronics" },
  { slug: "mobiles", label: "Mobiles and tablets" },
  { slug: "home", label: "Home and furniture" },
  { slug: "fashion", label: "Fashion" },
  { slug: "kids", label: "Kids and baby" },
  { slug: "sports", label: "Sports and outdoors" },
  { slug: "books", label: "Books and hobbies" },
  { slug: "vehicles", label: "Vehicles and parts" },
  { slug: "collectibles", label: "Collectibles" },
  { slug: "other", label: "Other" },
];

/**
 * A list of matcher phrases (P4-04 plan §3): each 1–`max` characters, something left after normalising. Empty is
 * allowed: no keyword holds (contact details still do).
 */
const phrases = (count: number, max: number) =>
  z
    .array(z.string().trim().min(1).max(max))
    .max(count)
    .refine((list) => list.every((p) => normalise(p) !== ""), "a phrase normalises to nothing");

/** What the editor may save: no two phrases the same once normalised ("Vape" and "v4pe" are one term). */
const phraseListInput = (count: number, max: number) =>
  phrases(count, max).refine(
    (list) => new Set(list.map(normalise)).size === list.length,
    "two phrases are the same once normalised",
  );

/**
 * What is stored, as read: of phrases that are the same once normalised the first one counts. They were different when
 * saved if the normaliser learned a look-alike since, and that must never drop the whole list for the defaults (P5-14).
 */
const phraseList = (count: number, max: number) =>
  phrases(count, max).transform((list) => {
    const seen = new Set<string>();
    return list.filter((p) => {
      const term = normalise(p);
      return seen.has(term) ? false : seen.add(term);
    });
  });

export const PROHIBITED_KEYWORDS_MAX = 2000;
export const ALLOWED_EXCEPTIONS_MAX = 500;

/**
 * Anti-nudging (P4-09 security check NOTE 14, COMPLIANCE §1): a chip can't point at a score, a review or a reward.
 * Digits, star glyphs, "£", and the words star(s), review(s), reward(s), free, in any case; since the P4-C close
 * (security L2) the incentive words too: gold, point(s), bonus(es), offer(s), prize(s), win(s), discount(s), plays.
 * Whole words only, so "Golden pastries" and "Kids' play area" stay possible.
 */
const NUDGE =
  /\p{Nd}|[★☆⭐£]|\b(?:stars?|reviews?|rewards?|free|gold|points?|bonus(?:es)?|offers?|prizes?|wins?|discounts?|plays)\b/iu;
export const nudges = (label: string): boolean => NUDGE.test(label);
/** The editor's field error for a nudging chip (and the card's note). */
export const CHIP_NUDGE_MESSAGE =
  "No numbers, stars, £, or words like star, review, reward, free, gold, points, bonus, offer, prize, win or discount.";
/** A chip label as both the stored list and the editor's list check it: plain, one line, no link (security L1). */
const chipLabel = z
  .string()
  .trim()
  .min(1)
  .max(CHIP_LABEL_MAX)
  .refine(visibleOnly, "a hidden or control character")
  .refine((s) => !linkLike(s), "a link, web or email address");

/**
 * `review_chips` (P4-09 plan §2 decision 5): strict `{ id, label, retired? }` or a reserved `{ id, retired: true }`, so no chip can carry a rating or
 * anything that could depend on one. Ids unique across every entry (retired ones too, never reused); labels 1–30;
 * 1–20 active chips, their labels unique in any case and never nudging; ≤ 200 labelled entries and ≤ 1,000 id-only
 * (reserved) retired ones, which `mergeChips` keeps within both so a save never runs out (P4-C close L1). The nudge and
 * uniqueness rules read active chips only, so a retired chip can never make the whole list fall back.
 */
const reviewChips = z
  .array(
    z.union([
      z
        .object({
          id: z.string().regex(CHIP_ID),
          label: chipLabel,
          retired: z.literal(true).optional(),
        })
        .strict(),
      z.object({ id: z.string().regex(CHIP_ID), retired: z.literal(true) }).strict(),
    ]),
  )
  .max(CHIPS_TOTAL_MAX + CHIPS_RESERVED_MAX)
  .refine(
    (list) => list.filter((c) => "label" in c).length <= CHIPS_TOTAL_MAX,
    `at most ${String(CHIPS_TOTAL_MAX)} chips with a label`,
  )
  .refine(
    (list) => list.filter((c) => !("label" in c)).length <= CHIPS_RESERVED_MAX,
    `at most ${String(CHIPS_RESERVED_MAX)} reserved chip ids`,
  )
  .refine((list) => new Set(list.map((c) => c.id)).size === list.length, "two chips share an id")
  .superRefine((list, ctx) => {
    const active = list.filter((c): c is ReviewChip => "label" in c && c.retired !== true);
    if (active.length < 1 || active.length > CHIPS_ACTIVE_MAX)
      ctx.addIssue({ code: "custom", message: `between 1 and ${String(CHIPS_ACTIVE_MAX)} chips` });
    const labels = active.map((c) => c.label.toLowerCase());
    if (new Set(labels).size !== labels.length)
      ctx.addIssue({ code: "custom", message: "two chips have the same label" });
    for (const c of active)
      if (nudges(c.label))
        ctx.addIssue({
          code: "custom",
          message: `"${c.label}": ${CHIP_NUDGE_MESSAGE}`,
        });
  });

/** The banner builder's six templates (`src/lib/offers/banner-templates.ts`; a unit test keeps the two equal). */
export const BANNER_TEXT_TEMPLATE_IDS = [
  "molten",
  "vault",
  "ingot",
  "crown",
  "sparkle",
  "ribbon",
] as const;
export const BANNER_TEMPLATE_NAME_MAX = 24;
export const BANNER_SUGGESTED_HEADLINE_MAX = 60;

/** A template's tile label and suggested headline (decision 4): never drawn unless the shop types it. */
const bannerTemplateText = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(BANNER_TEMPLATE_NAME_MAX)
      .refine(visibleOnly, "a hidden or control character"),
    headline: z
      .string()
      .trim()
      .min(1)
      .max(BANNER_SUGGESTED_HEADLINE_MAX)
      .refine((s) => unsupportedChars(s).length === 0, "the banner font can't show a character"),
  })
  .strict();

const bannerTemplateTexts = z
  .object({
    molten: bannerTemplateText,
    vault: bannerTemplateText,
    ingot: bannerTemplateText,
    crown: bannerTemplateText,
    sparkle: bannerTemplateText,
    ribbon: bannerTemplateText,
  })
  .strict();

export type BannerTemplateTexts = z.output<typeof bannerTemplateTexts>;

const BANNER_TEMPLATE_TEXTS_DEFAULT: BannerTemplateTexts = {
  molten: { name: "Molten pour", headline: "Something golden this week" },
  vault: { name: "Vault", headline: "Unlock a little extra" },
  ingot: { name: "Gold bars", headline: "Worth its weight in gold" },
  crown: { name: "Crown", headline: "Treat yourself today" },
  sparkle: { name: "Sparkle", headline: "A little sparkle for you" },
  ribbon: { name: "Ribbon", headline: "Our gift to you" },
};

export const CONTENT_SETTING_SCHEMAS = {
  marketplace_categories: categories,
  prohibited_keywords: phraseList(PROHIBITED_KEYWORDS_MAX, 60),
  allowed_keyword_exceptions: phraseList(ALLOWED_EXCEPTIONS_MAX, 80),
  review_chips: reviewChips,
  banner_template_texts: bannerTemplateTexts,
} as const;

export type ContentSettingKey = keyof typeof CONTENT_SETTING_SCHEMAS;
export type ContentSettingValue<K extends ContentSettingKey> = z.output<
  (typeof CONTENT_SETTING_SCHEMAS)[K]
>;

export const CONTENT_SETTING_KEYS = Object.keys(CONTENT_SETTING_SCHEMAS) as [
  ContentSettingKey,
  ...ContentSettingKey[],
];

export const CONTENT_SETTING_DEFAULTS: { [K in ContentSettingKey]: ContentSettingValue<K> } = {
  marketplace_categories: [...MARKETPLACE_CATEGORIES_DEFAULT],
  prohibited_keywords: [...PROHIBITED_KEYWORDS_DEFAULT],
  allowed_keyword_exceptions: [...ALLOWED_KEYWORD_EXCEPTIONS_DEFAULT],
  review_chips: FEEDBACK_CHIPS.map((c): ReviewChip => ({ ...c })),
  banner_template_texts: structuredClone(BANNER_TEMPLATE_TEXTS_DEFAULT),
};

export const CONTENT_SETTING_DESCRIPTIONS: Record<ContentSettingKey, string> = {
  marketplace_categories: "Marketplace categories: slug and label, in display order",
  prohibited_keywords:
    "Prohibited keywords: a listing whose title or description contains one is held for review (COMPLIANCE §4)",
  allowed_keyword_exceptions:
    'Allowed phrases: a prohibited keyword inside one of these (e.g. "vapour barrier") doesn\'t hold a listing',
  review_chips:
    "Review chips: the phrases on the review sheet, the same for every rating; removed chips are retired, never deleted (COMPLIANCE §1)",
  banner_template_texts:
    "Banner template texts: each offer banner template's name and suggested headline (a placeholder, never drawn unless typed)",
};

/**
 * Who may save each setting (P4-09 plan §2 decision 10): the content keys owner + moderator, the game platform
 * settings owner only. `award_cap` and `review_help_daily_per_user` keep their own owner-only cards.
 */
export const CONTENT_SETTING_EDITORS: Readonly<
  Record<ContentSettingKey | "game_platform_settings", readonly ("owner" | "moderator")[]>
> = {
  marketplace_categories: ["owner", "moderator"],
  prohibited_keywords: ["owner", "moderator"],
  allowed_keyword_exceptions: ["owner", "moderator"],
  review_chips: ["owner", "moderator"],
  banner_template_texts: ["owner", "moderator"],
  game_platform_settings: ["owner"],
};

/**
 * The editor's chip list (P4-09 plan §2 decision 5): the active chips in their new order, `{ id?, label }`; an entry
 * without an id is a new chip. The server merges it into the stored list (`mergeChips`) and checks the result against
 * `review_chips`, so the stored shape (ids, retired chips) is never the client's to write.
 */
export const chipEditList = z
  .array(
    z
      .object({
        id: z.string().regex(CHIP_ID).optional(),
        label: chipLabel,
      })
      .strict(),
  )
  .min(1)
  .max(CHIPS_ACTIVE_MAX);

/** What the editor sends per key: the stored schema, except the phrase lists (no duplicates) and chips (the active list, merged on the server). */
export const CONTENT_SETTING_INPUTS = {
  ...CONTENT_SETTING_SCHEMAS,
  prohibited_keywords: phraseListInput(PROHIBITED_KEYWORDS_MAX, 60),
  allowed_keyword_exceptions: phraseListInput(ALLOWED_EXCEPTIONS_MAX, 80),
  review_chips: chipEditList,
} as const;

/**
 * A setting's version as the editor read it: the row's `updated_at` to the microsecond, in UTC
 * (`2026-12-12T10:00:00.123456Z`), compared as text with the locked row's, so a JavaScript `Date` (milliseconds)
 * never makes two different versions look the same. `null`: no row yet (the default is in force).
 */
export const SETTING_VERSION = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
export const settingVersion = z.string().regex(SETTING_VERSION);

export const CONTENT_SETTING_MESSAGES = {
  conflict: "Changed elsewhere. Reload to see the latest, then try again.",
  categoryInUse: (inUse: readonly { label: string; n: number }[]): string =>
    `A category live listings use can't be removed: ${inUse
      .map((c) => `${c.label} (${String(c.n)} ${c.n === 1 ? "listing" : "listings"})`)
      .join(", ")}. Keep it, or rename it instead.`,
} as const;

/** The value in force for a key: the stored one when it passes the key's schema, else the default. */
export function contentSettingValue<K extends ContentSettingKey>(
  key: K,
  stored: unknown,
): ContentSettingValue<K> {
  const parsed = CONTENT_SETTING_SCHEMAS[key].safeParse(stored);
  // TS widens the indexed schema's output to the union of every key's value; the key ties them together.
  return (
    parsed.success ? parsed.data : structuredClone(CONTENT_SETTING_DEFAULTS[key])
  ) as ContentSettingValue<K>;
}
