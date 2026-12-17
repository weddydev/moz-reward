import { FileWarning } from "lucide-react";
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { draftMarketplaceLegalPages, LEGAL_PAGES, type LegalRegistry } from "@/content/legal";
import { MARKETPLACE_RULES_PATH } from "@/lib/legal-paths";

/**
 * DR-02 (human 17 Dec 2026, security design check HIGH 1, TEMPORARY T-24): the Market is on for the staging demo
 * while its three policy pages are still solicitor drafts (H-74). Every Market screen says so, above the fold, until
 * all three are signed off; then this renders nothing and needs no code change. Production refuses the marketplace
 * flag while any of them is a draft, so this shows only on staging.
 */
export function MarketDraftNotice({
  pages = LEGAL_PAGES,
}: {
  pages?: LegalRegistry;
}): React.JSX.Element | null {
  if (draftMarketplaceLegalPages(pages).length === 0) return null;
  return (
    <aside
      className="border-line text-ink flex items-start gap-3 rounded-lg border px-4 py-3"
      data-testid="market-draft-notice"
      aria-label="Demo notice"
    >
      <Icon icon={FileWarning} size={24} className="text-gold-deep mt-0.5 shrink-0" />
      <p className="text-small">
        This is a demo. The Marketplace&apos;s rules are drafts awaiting legal review.{" "}
        <Link
          href={MARKETPLACE_RULES_PATH}
          prefetch={false}
          className="hit-44 font-semibold underline underline-offset-2"
        >
          Read the draft rules
        </Link>
      </p>
    </aside>
  );
}
