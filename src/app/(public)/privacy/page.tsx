import { notFound } from "next/navigation";
import { findLegalPage } from "@/content/legal";
import { LegalPageView } from "@/features/legal/LegalPageView";
import { legalPageMetadata } from "@/features/legal/metadata";
import { LEGAL_SHORT_PATHS, PRIVACY_PATH } from "@/lib/legal-paths";
import type { Metadata } from "next";

const SLUG = LEGAL_SHORT_PATHS[PRIVACY_PATH];

export function generateMetadata(): Metadata {
  return legalPageMetadata(findLegalPage(SLUG));
}

/** `/privacy` (P5-05): the Privacy Policy, the same page as `/legal/${SLUG}`. Public, session-free, no scripts needed. */
export default function Page(): React.JSX.Element {
  const page = findLegalPage(SLUG);
  if (!page) notFound();
  return <LegalPageView page={page} />;
}
