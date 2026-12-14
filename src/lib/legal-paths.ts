/**
 * Where the policy pages live (COMPLIANCE §4, §8; P4-05, P5-05). Client-safe, so the sell form, the report sheet, the
 * Market screens, the landing footer, `/join` and the game link to one set of addresses.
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

/** The Phase 5 policy pages (COMPLIANCE §8; P5-05), in the order the site's policy links list them. */
export const SITE_LEGAL_SLUGS = [
  "terms-of-use",
  "shop-terms",
  "privacy-policy",
  "cookie-notice",
  "review-policy",
  "game-rules",
  "acceptable-use",
] as const;
export type SiteLegalSlug = (typeof SITE_LEGAL_SLUGS)[number];

/** Short addresses (the landing footer, `/join`, the 18+ sheet); each serves the same page as `/legal/<slug>`. */
export const TERMS_PATH = "/terms";
export const SHOP_TERMS_PATH = "/terms/shop";
export const PRIVACY_PATH = "/privacy";
export const LEGAL_SHORT_PATHS = {
  [TERMS_PATH]: "terms-of-use",
  [SHOP_TERMS_PATH]: "shop-terms",
  [PRIVACY_PATH]: "privacy-policy",
} as const satisfies Record<string, SiteLegalSlug>;

const SHORT_PATH_OF: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(LEGAL_SHORT_PATHS).map(([path, slug]) => [slug, path]),
);

/** Where a link to a policy page points: its short address when it has one, else `/legal/<slug>`. */
export const legalHref = (slug: string): string =>
  Object.hasOwn(SHORT_PATH_OF, slug) ? (SHORT_PATH_OF[slug] ?? legalPath(slug)) : legalPath(slug);

export const GAME_RULES_PATH = legalPath("game-rules");
export const COOKIE_NOTICE_PATH = legalPath("cookie-notice");

export const SITE_LEGAL_LINKS: readonly { slug: SiteLegalSlug; label: string; href: string }[] = (
  [
    ["terms-of-use", "Terms of Use"],
    ["shop-terms", "Shop Terms"],
    ["privacy-policy", "Privacy Policy"],
    ["cookie-notice", "Cookies"],
    ["review-policy", "Reviews"],
    ["game-rules", "Game Rules"],
    ["acceptable-use", "Acceptable Use"],
  ] as const
).map(([slug, label]) => ({ slug, label, href: legalHref(slug) }));
