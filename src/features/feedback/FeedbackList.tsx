import { TransitionLink } from "@/components/motion";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { formatDate } from "@/lib/format-date";
import type { InboxRow } from "@/server/repos/feedback-inbox";
import { customerLabel, INBOX_PATH } from "./inbox";
import { Stars } from "./Stars";

export function FeedbackList({ rows }: { rows: readonly InboxRow[] }): React.JSX.Element {
  return (
    <ul aria-label="Feedback" className="flex flex-col gap-3">
      {rows.map((row) => (
        <li key={row.id} data-testid="feedback-row">
          <TransitionLink href={`${INBOX_PATH}/${row.id}`} className="block rounded-[24px]">
            <Card lift className="flex flex-col gap-2 p-4">
              <FeedbackSummary row={row} />
              {row.chips.length > 0 ? (
                <p className="text-small text-ink-2">{row.chips.map((c) => c.label).join(" · ")}</p>
              ) : null}
              {row.reply ? (
                <Badge tone="open" className="self-start">
                  Replied
                </Badge>
              ) : null}
            </Card>
          </TransitionLink>
        </li>
      ))}
    </ul>
  );
}

/** Who, how many stars, when and the start of the note. Overview's card shows it too. */
export function FeedbackSummary({ row }: { row: InboxRow }): React.JSX.Element {
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-h3 min-w-0 truncate" dir="auto">
          {customerLabel(row)}
        </span>
        <Stars stars={row.stars} />
        <span className="text-small text-ink-2">{formatDate(row.createdAt)}</span>
      </span>
      {row.note ? (
        <span dir="auto" className="text-body line-clamp-2 [overflow-wrap:anywhere]">
          {row.note}
        </span>
      ) : null}
    </>
  );
}
