import { notFound } from "next/navigation";
import { findLegalPage } from "@/content/legal";
import { LegalPageView } from "@/features/legal/LegalPageView";
import type { Metadata } from "next";

type Params = Promise<{ slug: string }>;

/** Drafts are kept out of search results until the solicitor signs them off (H-74). */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const page = findLegalPage((await params).slug);
  if (!page) return { title: "Page not found", robots: { index: false } };
  return {
    title: page.title,
    description: page.summary,
    robots: page.draft ? { index: false, follow: true } : undefined,
  };
}

/**
 * `/legal/<slug>` (COMPLIANCE §8, P4-05): the policy pages. Public and session-free, so they open signed out and
 * whether or not the `marketplace` flag is on (the flag service refuses a production marketplace while one of its
 * pages is missing). An unknown slug is the real 404 page (no loading fallback here, so `notFound()` keeps its status).
 */
export default async function LegalPage({
  params,
}: {
  params: Params;
}): Promise<React.JSX.Element> {
  const page = findLegalPage((await params).slug);
  if (!page) notFound();
  return <LegalPageView page={page} />;
}
