import { MARKETPLACE_LEGAL_SLUGS } from "@/lib/legal-paths";
import { ACCEPTABLE_USE } from "./acceptable-use";
import { COOKIE_NOTICE } from "./cookie-notice";
import { GAME_RULES } from "./game-rules";
import { MARKETPLACE_RULES } from "./marketplace-rules";
import { PRIVACY_POLICY } from "./privacy-policy";
import { PROHIBITED_ITEMS } from "./prohibited-items";
import { REPORTING_AND_COMPLAINTS } from "./reporting-and-complaints";
import { REVIEW_POLICY } from "./review-policy";
import { SHOP_TERMS } from "./shop-terms";
import { TERMS_OF_USE } from "./terms-of-use";
import type { LegalPage } from "./types";

export type LegalRegistry = Readonly<Record<string, LegalPage | undefined>>;

/**
 * Every policy page served at `/legal/<slug>` (COMPLIANCE §8): the marketplace's three (P4-05) and the Phase 5 seven
 * (P5-05; `/terms`, `/terms/shop` and `/privacy` serve three of them too).
 */
export const LEGAL_PAGES: LegalRegistry = {
  [TERMS_OF_USE.slug]: TERMS_OF_USE,
  [SHOP_TERMS.slug]: SHOP_TERMS,
  [PRIVACY_POLICY.slug]: PRIVACY_POLICY,
  [COOKIE_NOTICE.slug]: COOKIE_NOTICE,
  [REVIEW_POLICY.slug]: REVIEW_POLICY,
  [GAME_RULES.slug]: GAME_RULES,
  [ACCEPTABLE_USE.slug]: ACCEPTABLE_USE,
  [MARKETPLACE_RULES.slug]: MARKETPLACE_RULES,
  [PROHIBITED_ITEMS.slug]: PROHIBITED_ITEMS,
  [REPORTING_AND_COMPLAINTS.slug]: REPORTING_AND_COMPLAINTS,
};

export const findLegalPage = (
  slug: string,
  pages: LegalRegistry = LEGAL_PAGES,
): LegalPage | null => (Object.hasOwn(pages, slug) ? (pages[slug] ?? null) : null);

/**
 * The pages among `slugs` that are not ready to serve: missing from the registry, filed under another slug, untitled
 * or empty (P4-05 C-213 for the marketplace; P5-05 C-308 for the Game Rules). Never throws, so a guard built on it
 * refuses with a reason instead of failing the request.
 */
export function missingLegalPages(
  slugs: readonly string[],
  pages: LegalRegistry = LEGAL_PAGES,
): string[] {
  return slugs.filter((slug) => {
    const page = findLegalPage(slug, pages);
    return (
      !page ||
      page.slug !== slug ||
      page.title.trim() === "" ||
      page.sections.length === 0 ||
      page.sections.some((s) => s.blocks.length === 0)
    );
  });
}

/**
 * The marketplace's legal pages that are not ready to serve (COMPLIANCE §4: the marketplace can't go live without
 * them; P4-05, C-213). The flag service refuses to turn the marketplace on in production while this is not empty,
 * and the boot check stops the server.
 */
export function missingMarketplaceLegalPages(pages: LegalRegistry = LEGAL_PAGES): string[] {
  return missingLegalPages(MARKETPLACE_LEGAL_SLUGS, pages);
}

/**
 * The marketplace's legal pages still marked "Draft — requires legal review" (H-74 not signed off). Production treats
 * them as not live (COMPLIANCE §4, fail safe: the replacement for P4-01's force-off must not be weaker).
 */
export function draftMarketplaceLegalPages(pages: LegalRegistry = LEGAL_PAGES): string[] {
  return MARKETPLACE_LEGAL_SLUGS.filter((slug) => findLegalPage(slug, pages)?.draft === true);
}
