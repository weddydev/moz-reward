import type { LegalPage } from "@/content/legal/types";
import { legalHref } from "@/lib/legal-paths";
import type { Metadata } from "next";

/**
 * A policy page's metadata, at `/legal/<slug>` or its short address (P5-05): drafts stay out of search results until
 * the solicitor signs them off (H-74); a page with a short address names it as canonical, so the two addresses count as
 * one page.
 */
export function legalPageMetadata(page: LegalPage | null): Metadata {
  if (!page) return { title: "Page not found", robots: { index: false } };
  return {
    title: page.title,
    description: page.summary,
    alternates: { canonical: legalHref(page.slug) },
    robots: page.draft ? { index: false, follow: true } : undefined,
  };
}
