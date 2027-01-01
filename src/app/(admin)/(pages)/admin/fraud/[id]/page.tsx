import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { FraudFlagActions } from "@/features/admin/fraud/FraudFlagActions";
import {
  evidenceLines,
  FAILED_ACTION,
  flagStatus,
  ruleExplain,
  ruleLabel,
  SEVERITY,
} from "@/features/admin/fraud/view";
import { formatDateTime } from "@/lib/format-date";
import { FRAUD_PENDING_FINAL } from "@/lib/fraud/flags";
import { isAppError } from "@/server/errors";
import { gateAdminRoute } from "@/server/portal/gate";
import { FRAUD_ACTORS, readFraudFlagDetail } from "@/server/services/fraud-monitor";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Fraud flag" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The roles the shop and customer admin pages allow (route matrix): only they get those links. */
const PAGE_READERS = ["owner", "support"] as const;

function Section({
  id,
  title,
  className,
  children,
}: {
  id: string;
  title: string;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-labelledby={id} data-testid={id} className={className}>
      <Card className="flex flex-col gap-3 p-5">
        <h2 id={id} className="text-h3">
          {title}
        </h2>
        {children}
      </Card>
    </section>
  );
}

/** One `<dl>` pair; `wide` takes both columns (on this `div` itself: a second one around it breaks the list, axe). */
function Fact({
  label,
  wide = false,
  children,
}: {
  label: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-0.5 ${wide ? "sm:col-span-2" : ""}`}>
      <dt className="text-small text-ink-2">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const linkClass = "hit-44 inline-block font-semibold underline underline-offset-2";

/**
 * One fraud flag (P4-08 plan §6; PRODUCT §16): the rule in plain words, its evidence numbers, the records it names
 * (the shop and customer pages linked only for the roles those pages allow), where it stands (pending states and
 * `action_failed`, M8) and its history, with the actions that fit this flag and this admin. Readers: admin owner,
 * support and moderator; each view is audited (`admin.read` with the flag id, M1). An unknown or malformed id is the
 * 404 page. The flag holds ids and numbers only, so this page shows no customer's name, email or phone number.
 */
export default async function AdminFraudFlagPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { scope, role } = await gateAdminRoute("/admin/fraud/[id]");
  const { id: flagId } = await params;
  if (!UUID.test(flagId)) notFound();
  const flag = await readFraudFlagDetail(scope, flagId).catch((err: unknown) => {
    if (isAppError(err) && err.code === "NOT_FOUND") return null;
    throw err;
  });
  if (!flag) notFound();

  const actor = FRAUD_ACTORS.includes(role);
  const pages = (PAGE_READERS as readonly string[]).includes(role);
  const open = flag.status === "open";
  const status = flagStatus(flag.status, flag.resolution);
  const evidence = evidenceLines(flag.rule, flag.details);
  const sessionId =
    typeof flag.details["sessionId"] === "string" ? flag.details["sessionId"] : null;
  const failed = flag.resolution === "action_failed";
  const inProgress = flag.resolution !== null && flag.resolution in FRAUD_PENDING_FINAL;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <Link
        href="/admin/fraud"
        className="hit-44 text-small inline-flex items-center gap-1 self-start font-semibold underline-offset-2 hover:underline"
      >
        <Icon icon={ArrowLeft} size={16} />
        Fraud monitor
      </Link>
      <div className="flex flex-col gap-2">
        <h1 className="text-h1 min-w-0 [overflow-wrap:anywhere]">{ruleLabel(flag.rule)}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={SEVERITY[flag.severity].tone}>
            <span data-testid="fraud-severity-badge">{SEVERITY[flag.severity].label} severity</span>
          </Badge>
          <Badge tone={status.tone}>
            <span data-testid="fraud-flag-status">{status.label}</span>
          </Badge>
        </div>
      </div>
      {failed ? (
        <p
          className="text-body bg-warning-tint rounded-2xl p-4"
          role="status"
          data-testid="fraud-failed-note"
        >
          The worker couldn&apos;t finish{" "}
          {FAILED_ACTION[flag.failedResolution ?? "action_failed"] ?? "the action"}.{" "}
          {actor
            ? "Retry it once the cause is fixed (the System page lists the failed job)."
            : "An admin owner or support can retry it."}
        </p>
      ) : null}

      {/* One grid (P4-C close, design review MEDIUM 2): on a phone the actions follow the evidence, before the records
          and history, instead of ~1,100 px down behind the dock; from lg the actions take the right column across all
          three rows (the last row takes any extra height), so the desktop layout is unchanged. */}
      <div
        className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_1fr] lg:items-start"
        data-testid="fraud-flag-layout"
      >
        <Section id="fraud-evidence" title="What the rule saw" className="min-w-0 lg:col-start-1">
          <p className="text-body">{ruleExplain(flag.rule)}</p>
          {evidence.length > 0 ? (
            <ul className="text-body flex flex-col gap-1" data-testid="fraud-evidence-lines">
              {evidence.map((line) => (
                <li key={line} className="tabular-nums">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
        </Section>

        <div
          className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-3 lg:row-start-1"
          data-testid="fraud-flag-actions-column"
        >
          <FraudFlagActions
            flagId={flag.id}
            shopName={flag.shopName}
            failedResolution={flag.failedResolution}
            allowed={{
              review: open,
              reverse: actor && flag.fits.reverse,
              suspendCustomer: actor && flag.fits.suspendCustomer,
              suspendStaff: actor && flag.fits.suspendStaff,
              contactShop: actor && flag.fits.contactShop,
              voidGameSession: actor && flag.fits.voidGameSession,
              retry: actor && flag.fits.retry,
            }}
          />
          {!open && !failed && !inProgress ? (
            <p className="text-small text-ink-2" data-testid="fraud-closed-note">
              This flag is closed. Its history stays for 24 months.
            </p>
          ) : null}
        </div>

        <Section id="fraud-records" title="Linked records" className="min-w-0 lg:col-start-1">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {flag.shopId ? (
              <Fact label="Shop">
                <span className="flex flex-col items-start">
                  {pages ? (
                    <Link href={`/admin/shops/${flag.shopId}`} className={linkClass}>
                      {flag.shopName ?? "Open the shop"}
                    </Link>
                  ) : (
                    (flag.shopName ?? "—")
                  )}
                  <Link
                    href={`/admin/fraud?shop=${flag.shopId}`}
                    className="text-small inline-flex min-h-11 items-center underline underline-offset-2"
                    data-testid="fraud-shop-flags"
                  >
                    Other flags about this shop
                  </Link>
                </span>
              </Fact>
            ) : null}
            {flag.entity === "receipt" ? (
              <Fact label="Receipt">
                <span data-testid="fraud-receipt">
                  {flag.receiptNumber === null
                    ? "Not found"
                    : `No. ${String(flag.receiptNumber)} · ${flag.receiptReversed ? "reversed" : "not reversed"}`}
                </span>
              </Fact>
            ) : null}
            {flag.subjectUserId ? (
              <Fact label="Customer">
                {pages ? (
                  <Link
                    href={`/admin/customers/${flag.subjectUserId}`}
                    className={linkClass}
                    data-testid="fraud-customer-link"
                  >
                    Open the customer&apos;s page
                  </Link>
                ) : (
                  "A customer account (admin owner and support open it)"
                )}
              </Fact>
            ) : null}
            {flag.staffUserId ? (
              <Fact label="Team member">
                {pages && flag.shopId ? (
                  <Link href={`/admin/shops/${flag.shopId}`} className={linkClass}>
                    On the shop&apos;s team
                  </Link>
                ) : (
                  "A member of the shop's team"
                )}
              </Fact>
            ) : null}
            {sessionId ? <Fact label="Game">One Stack the Gold game</Fact> : null}
          </dl>
        </Section>

        <Section id="fraud-history" title="History" className="min-w-0 lg:col-start-1">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Fact label="Raised">{formatDateTime(flag.createdAt)}</Fact>
            <Fact label="Status">{status.label}</Fact>
            {flag.resolvedBy ? (
              <Fact label="By">
                {flag.resolvedBy === scope.userId ? "You" : "Another admin"}
                {role === "owner" ? (
                  <>
                    {" "}
                    (
                    <Link href="/admin/audit" className="hit-44 underline underline-offset-2">
                      audit log
                    </Link>
                    )
                  </>
                ) : null}
              </Fact>
            ) : null}
            {flag.closedAt ? <Fact label="Closed">{formatDateTime(flag.closedAt)}</Fact> : null}
            {flag.contactMessage ? (
              <Fact label="Message to the shop" wide>
                <span className="whitespace-pre-line" data-testid="fraud-contact-message">
                  {flag.contactMessage}
                </span>
              </Fact>
            ) : null}
          </dl>
        </Section>
      </div>
    </div>
  );
}
