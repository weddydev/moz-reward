import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { DSAR_ME_REFUSALS, type DsarRefusal } from "@/features/account/link-copy";
import { SignOutButton } from "@/features/auth/SignOutButton";
import { BlockedSellers } from "@/features/marketplace/BlockedSellers";
import { AgeRow } from "@/features/me/AgeRow";
import { DataExportNotice } from "@/features/me/DataExportNotice";
import { AccountMenu, ActivityMenu, HelpRow } from "@/features/me/MeMenu";
import { ProfileHeader } from "@/features/me/ProfileHeader";
import { RecapCard } from "@/features/me/RecapCard";
import { RecoveryNotice } from "@/features/me/RecoveryNotice";
import { SettingsCard } from "@/features/me/SettingsCard";
import { MemberQrCard } from "@/features/member-card/MemberQrCard";
import { londonYearMonth } from "@/lib/age";
import { formatMemberId } from "@/lib/code-format";
import { formatDate, formatDateTime, formatMonthYear } from "@/lib/format-date";
import { recapShownMonths } from "@/lib/recap";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { readOwnMeStats } from "@/server/repos/me-stats";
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
 * Me (P1-14: the member card with the live member QR, DESIGN §6). fix-qa-1212: a Settings card (notification
 * settings) in the slot the placeholder kept; the profile arrives with P5-01. An account without a customer profile (not joined anywhere yet) has no card. P2-13: a
 * pending move of the login email (with Cancel) and a ready copy of their data (with Download) show first; a
 * refused download comes back here with `?data=<reason>`. P3-12: the latest monthly recap (last month's, else the
 * month before's) with Share as a card. P4-01: while the Market is on, the sellers they blocked, with Unblock. P4-03: "Confirm you're 18 or over" until
 * confirmed (the under-18 message while an answer locks it). P5-01 (DESIGN §15 screen 12): the profile header with
 * stats, the menu (account, their shops, help), display settings, sign out, and a copy of their data being made.
 */
export default async function MePage({
  searchParams,
}: PageProps<"/me">): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/me");
  const scope = await requireCustomer(principal);
  const [card, notices, recap, market, age, stats] = await Promise.all([
    ownMemberCard(scope),
    readMeNotices(scope),
    readOwnLatestRecap(scope, recapShownMonths(new Date())),
    isEnabled("marketplace"),
    readOwnAge(scope),
    readOwnMeStats(scope),
  ]);
  const blocks = market ? await loadOwnBlocks(scope) : null;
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
        {notices.exportPending ? (
          <p
            role="status"
            className="bg-surface-2 text-body rounded-lg px-4 py-3"
            data-testid="me-export-pending"
          >
            We&apos;re preparing a copy of your data (asked for on{" "}
            {formatDate(notices.exportPending.requestedAt)}). We&apos;ll email you when it&apos;s
            ready.
          </p>
        ) : null}
      </div>
      {/* DESIGN §15 screen 12: profile and member card on the left, the rest on the right (desktop); one column on
          a phone, in reading order. */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start">
        <div className="flex min-w-0 flex-col gap-6">
          <ProfileHeader
            name={card?.fullName ?? null}
            memberSince={card ? `Member since ${formatMonthYear(card.createdAt)}` : null}
            stats={stats}
          />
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
          {card && !age.adult ? (
            <AgeRow
              today={londonYearMonth(new Date())}
              refusal={age.lockedUntil ? "under_18" : null}
            />
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          {recap ? <RecapCard recap={recap} /> : null}
          <AccountMenu />
          <ActivityMenu market={market} />
          {/* fix-qa-1212 Customer 5: Settings fills the slot the "Nothing here yet" placeholder kept. */}
          <SettingsCard />
          {blocks ? (
            <BlockedSellers
              blocks={blocks.map((b) => ({
                sellerCode: b.sellerCode,
                name: b.name,
                blockedOn: formatDate(new Date(b.blockedAt)),
              }))}
            />
          ) : null}
          <HelpRow />
          <SignOutButton to="/sign-in" />
        </div>
      </div>
    </div>
  );
}
