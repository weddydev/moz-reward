import Link from "next/link";
import { legalPath, MARKETPLACE_LEGAL_LINKS } from "@/lib/legal-paths";

/**
 * The Market's footer (P4-05, COMPLIANCE §4): the Marketplace Rules, Prohibited items and Reporting and complaints
 * pages, at the foot of the Market, every listing and every seller profile. Plain links (no prefetch), underlined at
 * rest with a 44 px hit area (DESIGN §13), as the shop landing footer; each link is 44 px tall, so wrapped rows
 * never overlap their hit areas (P4-A close D4).
 */
export function MarketPolicyLinks(): React.JSX.Element {
  return (
    <footer className="border-line border-t pt-4" data-testid="market-policies">
      <nav aria-label="Marketplace policies">
        <ul className="text-small text-ink-2 flex flex-wrap gap-x-5 gap-y-0">
          {MARKETPLACE_LEGAL_LINKS.map((link) => (
            <li key={link.slug}>
              <Link
                href={legalPath(link.slug)}
                prefetch={false}
                className="hit-44 inline-flex min-h-11 items-center underline underline-offset-2"
              >
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </footer>
  );
}
