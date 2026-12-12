import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { DSAR_ME_REFUSALS, type DsarRefusal } from "@/features/account/link-copy";
import { BlockedSellers } from "@/features/marketplace/BlockedSellers";
import { AgeRow } from "@/features/me/AgeRow";
import { DataExportNotice } from "@/features/me/DataExportNotice";
import { RecapCard } from "@/features/me/RecapCard";
import { RecoveryNotice } from "@/features/me/RecoveryNotice";
import { MemberQrCard } from "@/features/member-card/MemberQrCard";
import { londonYearMonth } from "@/lib/age";
import { formatMemberId } from "@/lib/code-format";
import { formatDate, formatDateTime, formatMonthYear } from "@/lib/format-date";
import { recapShownMonths } from "@/lib/recap";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { ownMemberCard } from "@/server/repos/profiles";
import { readOwnLatestRecap } from "@/server/repos/recaps";
import { readOwnAge } from "@/server/services/age";
import { isEnabled } from "@/server/services/flags";
import { loadOwnBlocks } from "@/server/services/listing-reads";
import { readMeNotices } from "@/server/services/me-notices";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Me" };

const refusalOf = (v: string | string[] | undefined): DsarRefusal | null =>
  typeof v === "string" && Object.hasOwn(DSAR_ME_REFUSALS, v) ? (v as DsarRefusal) : null;

/**
 * Me (P1-14: the member card with the live member QR, DESIGN §6). Profile and settings arrive later; their slot
 * keeps the placeholder. An account without a customer profile (not joined anywhere yet) has no card. P2-13: a
 * pending move of the login email (with Cancel) and a ready copy of their data (with Download) show first; a
 * refused download comes back here with `?data=<reason>`. P3-12: the latest monthly recap (last month's, else the
 * month before's) with Share as a card. P4-01: while the Market is on, the sellers they blocked, with Unblock. P4-03: "Confirm you're 18 or over" until
 * confirmed (the under-18 message while an answer locks it).
 */
export default async function MePage({
  searchParams,
}: PageProps<"/me">): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/me");
  const scope = await requireCustomer(principal);
  const [card, notices, recap, blocks, age] = await Promise.all([
    ownMemberCard(scope),
    readMeNotices(scope),
    readOwnLatestRecap(scope, recapShownMonths(new Date())),
    isEnabled("marketplace").then((on) => (on ? loadOwnBlocks(scope) : null)),
    readOwnAge(scope),
  ]);
  const refusal = refusalOf((await searchParams).data);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <h1 className="text-h1">Me</h1>
      {refusal ? (
        <p role="alert" className="text-body text-danger" data-testid="me-export-refused">
          {DSAR_ME_REFUSALS[refusal]}
        </p>
      ) : null}
      {/* Always rendered (hidden while empty), so the recovery notice keeps its place, and its "Change
          stopped", across the refresh that follows a stop (KI-319). */}
      <div className="flex flex-col gap-6 empty:hidden lg:grid lg:grid-cols-2 lg:items-start">
        <RecoveryNotice
          recovery={
            notices.recovery
              ? {
                  recoveryId: notices.recovery.recoveryId,
                  newEmailMasked: notices.recovery.newEmailMasked,
                  changesAt: formatDateTime(notices.recovery.changesAt),
                }
              : null
          }
        />
        {notices.dataExport ? (
          <DataExportNotice
            requestId={notices.dataExport.requestId}
            availableUntil={formatDateTime(notices.dataExport.availableUntil)}
            downloadsLeft={notices.dataExport.downloadsLeft}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start">
        {card ? (
          <MemberQrCard
            name={card.fullName}
            memberId={formatMemberId(card.memberId)}
            since={`since ${formatMonthYear(card.createdAt)}`}
          />
        ) : (
          <Card data-testid="member-card-none">
            <EmptyState
              title="No member card yet"
              message="Join a shop and your member card shows here, ready to show at the till."
            />
          </Card>
        )}
        {/* The placeholder only fills an empty column: "Nothing here yet" above a recap, the age row or the blocked
            sellers read wrong (P3-D close design; P4-A close D2). */}
        {recap ? (
          <RecapCard recap={recap} />
        ) : (card && !age.adult) || blocks ? null : (
          <Card data-testid="placeholder-card">
            <EmptyState
              title="Nothing here yet"
              message="Your profile and settings will show here."
            />
          </Card>
        )}
        {card && !age.adult ? (
          <AgeRow
            today={londonYearMonth(new Date())}
            refusal={age.lockedUntil ? "under_18" : null}
          />
        ) : null}
        {blocks ? (
          <BlockedSellers
            blocks={blocks.map((b) => ({
              sellerCode: b.sellerCode,
              name: b.name,
              blockedOn: formatDate(new Date(b.blockedAt)),
            }))}
          />
        ) : null}
      </div>
    </div>
  );
}
