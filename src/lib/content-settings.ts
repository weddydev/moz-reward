/**
 * Content settings keys (PRODUCT §15 "Content settings"; P4-01 creates the store's read API, P4-04 adds the moderation
 * keys, P4-09 the admin editor). One zod schema per key and a seeded default; a stored value that fails its schema is
 * never used (the default is), so a bad edit can't break a page. Client-safe: no server imports.
 */
import { z } from "zod";
import {
  ALLOWED_KEYWORD_EXCEPTIONS_DEFAULT,
  PROHIBITED_KEYWORDS_DEFAULT,
} from "./moderation/default-terms";
import { normalise } from "./moderation/normalise";

const slug = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const label = z.string().trim().min(1).max(40);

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
 * A list of matcher phrases (P4-04 plan §3): each 1–`max` characters, something left after normalising, and no two
 * the same once normalised ("Vape" and "v4pe" are one term). Empty is allowed: no keyword holds (contact details still
 * do).
 */
const phraseList = (count: number, max: number) =>
  z
    .array(z.string().trim().min(1).max(max))
    .max(count)
    .refine((list) => list.every((p) => normalise(p) !== ""), "a phrase normalises to nothing")
    .refine(
      (list) => new Set(list.map(normalise)).size === list.length,
      "two phrases are the same once normalised",
    );

export const PROHIBITED_KEYWORDS_MAX = 2000;
export const ALLOWED_EXCEPTIONS_MAX = 500;

export const CONTENT_SETTING_SCHEMAS = {
  marketplace_categories: categories,
  prohibited_keywords: phraseList(PROHIBITED_KEYWORDS_MAX, 60),
  allowed_keyword_exceptions: phraseList(ALLOWED_EXCEPTIONS_MAX, 80),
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
};

export const CONTENT_SETTING_DESCRIPTIONS: Record<ContentSettingKey, string> = {
  marketplace_categories: "Marketplace categories: slug and label, in display order",
  prohibited_keywords:
    "Prohibited keywords: a listing whose title or description contains one is held for review (COMPLIANCE §4)",
  allowed_keyword_exceptions:
    'Allowed phrases: a prohibited keyword inside one of these (e.g. "vapour barrier") doesn\'t hold a listing',
};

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
