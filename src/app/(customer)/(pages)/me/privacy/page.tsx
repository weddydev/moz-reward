import { ChevronLeft, ChevronRight, MessageSquareWarning, Trash2 } from "lucide-react";
import Link from "next/link";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { OPERATOR } from "@/content/legal/operator";
import { DataExportNotice } from "@/features/me/DataExportNotice";
import { ExportCard } from "@/features/me/ExportCard";
import { DELETE_CONFIRM_PATH, PRIVACY_PATH } from "@/lib/age";
import { COMPLAINT_ABOUT, COMPLAINT_STATUS, complaintReference } from "@/lib/complaints";
import { DSAR_FILE_DAYS } from "@/lib/dsar";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { listMyComplaints } from "@/server/services/complaints";
import { readMeNotices } from "@/server/services/me-notices";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy and data" };

/**
 * Me → Privacy and data (P5-01 plan §3, §5; PRODUCT §17, COMPLIANCE §2.7): a copy of their data (ask, being made, or
 * ready with Download), deleting the account (to the confirm), a complaint about their data (C-314, with the ones
 * already made), and the privacy policy.
 */
export default async function PrivacyAndDataPage(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/me/privacy");
  const scope = await requireCustomer(principal);
  const [notices, complaints] = await Promise.all([readMeNotices(scope), listMyComplaints(scope)]);
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pt-6 pb-10 lg:px-8 lg:pt-10">
      <TransitionLink
        href="/me"
        direction="back"
        className="hit-44 text-small text-ink-2 inline-flex items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Me
      </TransitionLink>
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Privacy and data</h1>
        <p className="text-body text-ink-2">
          Your data, your choice. Read how we use it in our{" "}
          <Link
            href={PRIVACY_PATH}
            prefetch={false}
            className="hit-44 font-semibold underline underline-offset-2"
          >
            Privacy Policy
          </Link>
          .
        </p>
      </div>
      {notices.dataExport ? (
        <DataExportNotice
          requestId={notices.dataExport.requestId}
          availableUntil={formatDateTime(notices.dataExport.availableUntil)}
          downloadsLeft={notices.dataExport.downloadsLeft}
        />
      ) : null}
      <ExportCard
        pendingSince={notices.exportPending ? formatDate(notices.exportPending.requestedAt) : null}
        ready={notices.dataExport !== null}
        fileDays={DSAR_FILE_DAYS}
      />
      <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="privacy-delete">
        <h2 className="text-h3">Delete my account</h2>
        <p className="text-body text-ink-2">
          Deletes your account and signs you out everywhere. Your gold and unredeemed rewards are
          lost. You&apos;ll see what is deleted and what is kept before you confirm.
        </p>
        <TransitionLink
          href={DELETE_CONFIRM_PATH}
          direction="forward"
          className="pressable text-body text-danger flex min-h-12 touch-manipulation items-center gap-2 self-start font-semibold"
          data-testid="privacy-delete-link"
        >
          <Icon icon={Trash2} size={20} /> Delete my account
          <Icon icon={ChevronRight} size={18} />
        </TransitionLink>
      </Card>
      <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="privacy-complaint">
        <h2 className="text-h3">Make a complaint about my data</h2>
        <p className="text-body text-ink-2">
          If you think your data wasn&apos;t handled properly, tell us. We acknowledge every
          complaint within 30 days.
        </p>
        <TransitionLink
          href="/me/privacy/complaint"
          direction="forward"
          className="pressable text-body flex min-h-12 touch-manipulation items-center gap-2 self-start font-semibold"
          data-testid="privacy-complaint-link"
        >
          <Icon icon={MessageSquareWarning} size={20} /> Make a complaint
          <Icon icon={ChevronRight} size={18} />
        </TransitionLink>
        {complaints.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-body font-semibold">Your complaints</h3>
            <ul className="divide-line flex flex-col divide-y" data-testid="privacy-complaints">
              {complaints.map((c) => (
                <li
                  key={c.id}
                  className="text-small flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2"
                >
                  <span>
                    <span className="font-semibold tabular-nums">{complaintReference(c.id)}</span> ·{" "}
                    {COMPLAINT_ABOUT[c.about]}
                  </span>
                  <span className="text-ink-2">
                    {formatDate(c.createdAt)} · {COMPLAINT_STATUS[c.status]}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>
      <p className="text-small text-ink-2">
        Questions about your data? Email{" "}
        <span className="font-semibold wrap-anywhere">{OPERATOR.privacyEmail}</span>.
      </p>
    </div>
  );
}
