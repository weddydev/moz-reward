import { ExternalLink } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { LEGACY_CONSENT_VERSION } from "@/lib/consent-versions";
import { SHOP_CATEGORIES, isShopCategory } from "@/lib/shop-categories";

export type ApplicationDetailsView = {
  businessName: string;
  tradingName: string | null;
  category: string;
  ownerName: string;
  email: string;
  phone: string;
  address: string[];
  googleLink: string | null;
  companiesHouse: string | null;
  /** DI-01: "Companies House number" for a UK shop, the country's registration label otherwise. */
  companyNumberLabel?: string;
  /** P5-14: the Shop Terms version agreed to on /join, as `resolveConsentVersion` reads it. */
  shopTerms: { label: string; known: boolean };
  plan: "Monthly" | "Lifetime";
  /** "3 Dec 2026". */
  applied: string;
};

/** "Version 2027-01-01", and what is odd about one that isn't a listed version. */
function termsText({ label, known }: ApplicationDetailsView["shopTerms"]): string {
  if (!known) return `Version ${label} (not a version we list)`;
  return label === LEGACY_CONSENT_VERSION
    ? `Version ${label} (before versions were recorded)`
    : `Version ${label}`;
}

function Row({
  label,
  children,
  testId,
}: {
  label: string;
  children: React.ReactNode;
  testId?: string;
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid={testId}>
      <dt className="text-small text-ink-2">{label}</dt>
      <dd className="text-body min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * Screen 20's details card (P2-09): everything the applicant gave on /join. The Google link opens in a new tab
 * without a referrer, and only when it is an https link (the form already insists on one).
 */
export function ApplicationDetails({ view }: { view: ApplicationDetailsView }): React.JSX.Element {
  const category = isShopCategory(view.category) ? SHOP_CATEGORIES[view.category] : view.category;
  const google = view.googleLink?.startsWith("https://") ? view.googleLink : null;
  return (
    <section aria-labelledby="application-details" data-testid="application-details">
      <Card className="flex flex-col gap-4 p-5 sm:p-6">
        <h2 id="application-details" className="text-h3">
          Details
        </h2>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Row label="Business name">{view.businessName}</Row>
          <Row label="Trading name">{view.tradingName ?? "—"}</Row>
          <Row label="Category">{category}</Row>
          <Row label="Plan applied for" testId="application-plan">
            {view.plan}
          </Row>
          <Row label="Owner">{view.ownerName}</Row>
          <Row label="Email">
            <a
              href={`mailto:${view.email}`}
              className="hit-44 inline-block underline underline-offset-2"
            >
              {view.email}
            </a>
          </Row>
          <Row label="Phone">
            <a
              href={`tel:${view.phone}`}
              className="hit-44 inline-block underline underline-offset-2"
            >
              {view.phone}
            </a>
          </Row>
          <Row label="Applied">{view.applied}</Row>
          <Row label="Shop Terms agreed" testId="application-shop-terms">
            {termsText(view.shopTerms)}
          </Row>
          <Row label="Address">
            {view.address.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </Row>
          <Row label="Google listing">
            {google ? (
              <a
                href={google}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex max-w-full items-center gap-1 underline underline-offset-2"
              >
                <span className="truncate">Open listing</span>
                <Icon icon={ExternalLink} size={14} className="shrink-0" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              "—"
            )}
          </Row>
          <Row label={view.companyNumberLabel ?? "Companies House number"}>
            <span className="font-mono">{view.companiesHouse ?? "—"}</span>
          </Row>
        </dl>
      </Card>
    </section>
  );
}
