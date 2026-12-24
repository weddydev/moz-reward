import { TransitionLink } from "@/components/motion";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { formatDate } from "@/lib/format-date";
import type { InboxRow } from "@/server/repos/feedback-inbox";
import { customerLabel, INBOX_PATH } from "./inbox";
import { Stars } from "./Stars";

function rowName(row: InboxRow, country: string | undefined): string {
  const name = `${customerLabel(row)}, ${String(row.stars)} out of 5 stars, ${formatDate(row.createdAt, country)}`;
  return row.reply ? `${name}, replied` : name;
}

/** `country`: the shop's, whose calendar the dates are on (none: the UK). */
export function FeedbackList({
  rows,
  country,
}: {
  rows: readonly InboxRow[];
  country?: string;
}): React.JSX.Element {
  return (
    <ul aria-label="Feedback" className="flex flex-col gap-3">
      {rows.map((row) => (
        <li key={row.id} data-testid="feedback-row">
          {/* Named by who, rating and date: the whole note as a link's name is too much to hear (P3-A close). */}
          <TransitionLink
            href={`${INBOX_PATH}/${row.id}`}
            aria-label={rowName(row, country)}
            className="block rounded-[24px]"
          >
            <Card
              lift
              className="flex flex-col gap-2 p-4 lg:grid lg:grid-cols-[14rem_minmax(0,1fr)_5.5rem_6rem] lg:items-start lg:gap-x-6"
            >
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:contents">
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 lg:col-start-1 lg:row-start-1 lg:flex-col lg:items-start">
                  <span className="text-h3 max-w-full min-w-0 truncate" dir="auto">
                    {customerLabel(row)}
                  </span>
                  <Stars stars={row.stars} />
                </span>
                <span className="text-small text-ink-2 lg:col-start-4 lg:row-start-1 lg:text-right">
                  {formatDate(row.createdAt, country)}
                </span>
              </span>
              {row.note || row.chips.length > 0 ? (
                <span className="flex flex-col gap-2 lg:col-start-2 lg:row-start-1 lg:max-w-[65ch]">
                  {row.note ? <Note text={row.note} /> : null}
                  {row.chips.length > 0 ? (
                    <span className="text-small text-ink-2">
                      {row.chips.map((c) => c.label).join(" · ")}
                    </span>
                  ) : null}
                </span>
              ) : null}
              {row.reply ? (
                <Badge
                  tone="open"
                  className="self-start lg:col-start-3 lg:row-start-1 lg:justify-self-start"
                >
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

/** A row of Overview's "Latest feedback" card. */
export function FeedbackSummary({
  row,
  country,
}: {
  row: InboxRow;
  country?: string;
}): React.JSX.Element {
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-body min-w-0 truncate font-semibold" dir="auto">
          {customerLabel(row)}
        </span>
        <Stars stars={row.stars} />
        <span className="text-small text-ink-2 sm:ml-auto">
          {formatDate(row.createdAt, country)}
        </span>
      </span>
      {row.note ? <Note text={row.note} /> : null}
    </>
  );
}

function Note({ text }: { text: string }): React.JSX.Element {
  return (
    <span dir="auto" className="text-body line-clamp-2 [overflow-wrap:anywhere]">
      {text}
    </span>
  );
}
