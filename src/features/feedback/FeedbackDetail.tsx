import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { PlanLock, PlanLockNotice } from "@/features/dashboard/PlanLock";
import { ReportButton } from "@/features/moderation/ReportButton";
import { formatDateTime } from "@/lib/format-date";
import type { InboxRow } from "@/server/repos/feedback-inbox";
import { customerLabel, visitText } from "./inbox";
import { ReplyForm } from "./ReplyForm";
import { Stars } from "./Stars";

const REPLY_TITLE = "feedback-reply-title";
const WORDS = "text-body [overflow-wrap:anywhere] whitespace-pre-wrap";

/** One piece of feedback and the shop's reply. Nothing here may reward the customer or lead to it (COMPLIANCE §1). */
export function FeedbackDetail({
  shopId,
  row,
  planLock,
  planLink,
  viewAs = false,
  country,
}: {
  shopId: string;
  row: InboxRow;
  /** Why replies are paused, or null. */
  planLock: string | null;
  planLink: boolean;
  /** An admin viewing the shop: read-only (the server refuses the reply as well). */
  viewAs?: boolean;
  /** The shop's country: its dates are on that clock (none: the UK). */
  country?: string;
}): React.JSX.Element {
  const former = row.customerName === null;
  return (
    <>
      <Card className="flex flex-col gap-4 p-5" data-testid="feedback-detail">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="text-h1 [overflow-wrap:anywhere]" dir="auto">
            {customerLabel(row)}
          </h1>
          <Stars stars={row.stars} />
        </div>
        <p className="text-small text-ink-2">
          {formatDateTime(row.createdAt, country)} · {visitText(row, country)}
        </p>
        {row.chips.length > 0 ? (
          <ul aria-label="What they chose" className="flex flex-wrap gap-2">
            {row.chips.map((c) => (
              <li key={c.id}>
                <Badge>{c.label}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
        {row.note ? (
          <p dir="auto" className={WORDS}>
            {row.note}
          </p>
        ) : (
          <p className="text-body text-ink-2">No note.</p>
        )}
        {/* P4-04 (plan §5, D6): the shop's own team reports abusive feedback (an admin viewing the shop can't; an erased
            customer's words are already gone). */}
        {viewAs || former ? null : (
          <ReportButton target={{ kind: "feedback", targetId: row.id, shopId }} />
        )}
      </Card>
      <Card className="flex flex-col gap-3 p-5" data-testid="feedback-reply">
        <h2
          id={REPLY_TITLE}
          tabIndex={-1}
          className="text-h2 self-start shadow-none! outline-none!"
        >
          Reply
        </h2>
        {row.reply ? (
          <>
            {row.reply.body ? (
              <p dir="auto" className={WORDS}>
                {row.reply.body}
              </p>
            ) : (
              <p className="text-body text-ink-2">This reply was removed with the account.</p>
            )}
            <p className="text-small text-ink-2">Sent {formatDateTime(row.reply.at, country)}</p>
          </>
        ) : former || row.customerLeft ? (
          <p className="text-body text-ink-2">
            {former ? "This customer deleted their account" : "This customer has left"}, so they
            can&apos;t get a reply.
          </p>
        ) : viewAs ? (
          <p className="text-body text-ink-2">
            You&rsquo;re viewing this shop. Only its own team can reply.
          </p>
        ) : (
          <>
            <PlanLockNotice reason={planLock} link={planLink} />
            <PlanLock reason={planLock}>
              <ReplyForm shopId={shopId} feedbackId={row.id} titleId={REPLY_TITLE} />
            </PlanLock>
          </>
        )}
      </Card>
    </>
  );
}
