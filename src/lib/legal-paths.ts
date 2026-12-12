/**
 * Where the marketplace's policy pages live (COMPLIANCE §4, §8; P4-05). Client-safe, so the sell form, the report
 * sheet and the Market screens link to one set of addresses.
 */
export const LEGAL_BASE_PATH = "/legal";

export const MARKETPLACE_LEGAL_SLUGS = [
  "marketplace-rules",
  "prohibited-items",
  "reporting-and-complaints",
] as const;
export type MarketplaceLegalSlug = (typeof MARKETPLACE_LEGAL_SLUGS)[number];

export const legalPath = (slug: string): string => `${LEGAL_BASE_PATH}/${slug}`;

export const MARKETPLACE_RULES_PATH = legalPath("marketplace-rules");
export const PROHIBITED_ITEMS_PATH = legalPath("prohibited-items");
export const REPORTING_PATH = legalPath("reporting-and-complaints");

/** The link labels every entry point uses. */
export const MARKETPLACE_LEGAL_LINKS: readonly { slug: MarketplaceLegalSlug; label: string }[] = [
  { slug: "marketplace-rules", label: "Marketplace Rules" },
  { slug: "prohibited-items", label: "Prohibited items" },
  { slug: "reporting-and-complaints", label: "Reporting and complaints" },
];
