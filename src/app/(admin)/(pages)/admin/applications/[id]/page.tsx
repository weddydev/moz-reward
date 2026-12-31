import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import {
  ApplicationDetails,
  type ApplicationDetailsView,
} from "@/features/admin/applications/ApplicationDetails";
import { ApplicationNotes } from "@/features/admin/applications/ApplicationNotes";
import { ApplicationReview } from "@/features/admin/applications/ApplicationReview";
import { ResendOwnerInvite } from "@/features/admin/applications/ResendOwnerInvite";
import { templateFor } from "@/features/admin/billing-view";
import { formatDay } from "@/lib/billing";
import { resolveConsentVersion } from "@/lib/consent-versions";
import { COUNTRIES, countryName } from "@/lib/countries";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { currencyOf } from "@/lib/money";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { londonDate } from "@/lib/time";
import { isAppError } from "@/server/errors";
import { gateAdminRoute } from "@/server/portal/gate";
import type { ActivatedShop } from "@/server/repos/application-reviews";
import { type ApplicationDetailPage, readApplicationDetail } from "@/server/services/applications";
import { invoiceSettingsReady } from "@/server/services/billing";
import { readPublicPlanPrices } from "@/server/services/plan-prices";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Application" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function load(
  scope: Parameters<typeof readApplicationDetail>[0],
  id: string,
): Promise<ApplicationDetailPage> {
  try {
    return await readApplicationDetail(scope, id.toLowerCase());
  } catch (err) {
    if (isAppError(err) && err.code === "NOT_FOUND") notFound();
    throw err;
  }
}

function Outcome({
  page,
  shop,
  canResend,
}: {
  page: ApplicationDetailPage;
  shop: ActivatedShop | null;
  /** M5: admin owner/support re-send the owner invite while the shop has no active owner. */
  canResend: boolean;
}): React.JSX.Element {
  const a = page.application;
  const decided = a.reviewedAt ? formatDate(a.reviewedAt) : null;
  return (
    <section aria-labelledby="application-outcome" data-testid="application-outcome">
      <Card className="flex flex-col gap-3 p-5">
        <h2 id="application-outcome" className="text-h3">
          {a.status === "approved" ? "Activated" : "Rejected"}
        </h2>
        {decided ? <p className="text-small text-ink-2">On {decided}</p> : null}
        {a.status === "approved" ? (
          shop ? (
            <dl className="flex flex-col gap-3">
              <div>
                <dt className="text-small text-ink-2">Shop</dt>
                <dd className="text-body">
                  <Link
                    href={`/s/${shop.shopCode}`}
                    className="hit-44 inline-block font-semibold underline underline-offset-2"
                    data-testid="outcome-shop-link"
                  >
                    {shop.name}
                  </Link>{" "}
                  <span className="text-ink-2 font-mono">({shop.shopCode})</span>
                </dd>
              </div>
              {page.ownerInvite ? (
                <div className="flex flex-col gap-2" data-testid="outcome-owner-invite">
                  <dt className="text-small text-ink-2">Owner invite</dt>
                  <dd className="text-body [overflow-wrap:anywhere]">
                    Waiting for {page.ownerInvite.email} to join
                  </dd>
                  {canResend ? (
                    <dd>
                      <ResendOwnerInvite applicationId={a.id} />
                    </dd>
                  ) : null}
                </div>
              ) : null}
              {shop.planType ? (
                <div>
                  <dt className="text-small text-ink-2">Plan</dt>
                  <dd className="text-body" data-testid="outcome-plan">
                    {shop.planType === "lifetime"
                      ? "Lifetime"
                      : `Monthly, until ${shop.expiresOn ? formatDay(shop.expiresOn) : "—"}`}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className="text-body">The shop has been created.</p>
          )
        ) : (
          <div>
            <p className="text-small text-ink-2">Reason sent to the applicant</p>
            <p
              className="text-body [overflow-wrap:anywhere] whitespace-pre-line"
              data-testid="outcome-reason"
            >
              {a.rejectionReason}
            </p>
          </div>
        )}
      </Card>
    </section>
  );
}

/**
 * Application review and activation (P2-09, DESIGN §15 screen 20): the details card, the team's notes, and for a
 * pending application the activation panel (admin owner/finance, TOTP step-up), the checklist and the sticky
 * actions (Activate; Reject for admin owner/support). A decided application shows its outcome instead. Readers:
 * admin owner, support and finance; each view is audited (M6). An unknown or malformed id is the 404 page.
 */
export default async function AdminApplicationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { scope, role } = await gateAdminRoute("/admin/applications/[id]");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const page = await load(scope, id);
  const a = page.application;
  const p = a.payload;
  const canActivate = role === "owner" || role === "finance";
  const canReject = role === "owner" || role === "support";
  const pending = a.status === "pending";
  const settingsReady = pending && canActivate ? await invoiceSettingsReady(scope) : false;
  const prices = pending && canActivate ? await readPublicPlanPrices() : NO_PLAN_PRICES;
  const view: ApplicationDetailsView = {
    businessName: p.businessName,
    tradingName: p.tradingName,
    category: p.category,
    ownerName: p.ownerName,
    email: a.email,
    phone: p.phone,
    // DI-01: a shop outside the UK shows its country as the address's last line.
    address: [
      p.addressLine1,
      p.addressLine2,
      p.town,
      p.postcode,
      a.country === "GB" ? null : countryName(a.country),
    ].filter((l): l is string => Boolean(l && l.trim())),
    googleLink: p.googleBusinessLink,
    companiesHouse: p.companiesHouseNumber,
    companyNumberLabel:
      a.country === "GB" ? "Companies House number" : COUNTRIES[a.country].companyNumber.label,
    shopTerms: resolveConsentVersion("shop-terms", a.termsVersion),
    plan: a.plan === "lifetime" ? "Lifetime" : "Monthly",
    applied: formatDate(a.createdAt),
  };
  const details = <ApplicationDetails view={view} />;
  const notes = (
    <ApplicationNotes
      applicationId={a.id}
      notes={page.notes.map((n) => ({
        id: n.id,
        author: n.authorName ?? "Moz Rewards team",
        at: formatDateTime(n.createdAt),
        atIso: n.createdAt.toISOString(),
        body: n.body,
      }))}
    />
  );
  const status = {
    pending: { tone: "warning", label: "Pending" },
    approved: { tone: "open", label: "Activated" },
    rejected: { tone: "closed", label: "Rejected" },
  } as const;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <Link
        href={pending ? "/admin/applications" : `/admin/applications?tab=${a.status}`}
        className="hit-44 text-small inline-flex items-center gap-1 self-start font-semibold underline-offset-2 hover:underline"
      >
        <Icon icon={ArrowLeft} size={16} />
        Applications
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-h1 min-w-0 [overflow-wrap:anywhere]">
          {p.tradingName ?? a.businessName}
        </h1>
        <Badge tone={status[a.status].tone} className="shrink-0">
          <span data-testid="application-status">{status[a.status].label}</span>
        </Badge>
      </div>
      {pending ? (
        <ApplicationReview
          applicationId={a.id}
          businessName={p.tradingName ?? a.businessName}
          appliedPlan={a.plan}
          currency={currencyOf(a.country)}
          prices={prices}
          template={templateFor(p.category)}
          today={londonDate(new Date())}
          canActivate={canActivate}
          canReject={canReject}
          settingsReady={settingsReady}
          canEditSettings={role === "owner"}
          details={details}
          notes={notes}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {details}
            {notes}
          </div>
          <div className="min-w-0 lg:self-start">
            <Outcome
              page={page}
              shop={page.shop}
              canResend={role === "owner" || role === "support"}
            />
          </div>
        </div>
      )}
    </div>
  );
}
