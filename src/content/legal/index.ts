import { MARKETPLACE_LEGAL_SLUGS } from "@/lib/legal-paths";
import { MARKETPLACE_RULES } from "./marketplace-rules";
import { PROHIBITED_ITEMS } from "./prohibited-items";
import { REPORTING_AND_COMPLAINTS } from "./reporting-and-complaints";
import type { LegalPage } from "./types";

export type LegalRegistry = Readonly<Record<string, LegalPage | undefined>>;

/** Every policy page served at `/legal/<slug>` (COMPLIANCE §8). P5-06 adds the rest of the drafts here. */
export const LEGAL_PAGES: LegalRegistry = {
  [MARKETPLACE_RULES.slug]: MARKETPLACE_RULES,
  [PROHIBITED_ITEMS.slug]: PROHIBITED_ITEMS,
  [REPORTING_AND_COMPLAINTS.slug]: REPORTING_AND_COMPLAINTS,
};

export const findLegalPage = (
  slug: string,
  pages: LegalRegistry = LEGAL_PAGES,
): LegalPage | null => (Object.hasOwn(pages, slug) ? (pages[slug] ?? null) : null);

/**
 * The marketplace's legal pages that are not ready to serve (COMPLIANCE §4: the marketplace can't go live without
 * them; P4-05, C-213): missing from the registry, filed under another slug, untitled or empty. The flag service
 * refuses to turn the marketplace on in production while this is not empty, and the boot check stops the server.
 */
export function missingMarketplaceLegalPages(pages: LegalRegistry = LEGAL_PAGES): string[] {
  return MARKETPLACE_LEGAL_SLUGS.filter((slug) => {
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
 * The marketplace's legal pages still marked "Draft — requires legal review" (H-74 not signed off). Production treats
 * them as not live (COMPLIANCE §4, fail safe: the replacement for P4-01's force-off must not be weaker).
 */
export function draftMarketplaceLegalPages(pages: LegalRegistry = LEGAL_PAGES): string[] {
  return MARKETPLACE_LEGAL_SLUGS.filter((slug) => findLegalPage(slug, pages)?.draft === true);
}
