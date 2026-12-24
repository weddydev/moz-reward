import { Card } from "@/components/ui/Card";
import { Stars } from "@/features/feedback/Stars";
import { formatDate } from "@/lib/format-date";
import type { OwnFeedback as Row } from "@/server/repos/feedback";
import { FeedbackHashScroll } from "./FeedbackHashScroll";

const WORDS = "text-body [overflow-wrap:anywhere] whitespace-pre-wrap";

/** The customer's own private feedback and the shop's replies (P3-03). The same for every rating (COMPLIANCE §1). */
export function OwnFeedback({
  shopName,
  rows,
  country,
}: {
  shopName: string;
  rows: readonly Row[];
  /** The shop's country: the dates are on its calendar (none: the UK). */
  country?: string;
}): React.JSX.Element {
  return (
    <Card className="flex flex-col gap-1 p-5" data-testid="own-feedback">
      <FeedbackHashScroll />
      <h2 className="text-h2">Your feedback</h2>
      <p className="text-small text-ink-2">Sent privately to {shopName}.</p>
      <ul aria-label="Your feedback" className="flex flex-col">
        {rows.map((row) => (
          // The reply notice opens this id.
          <li
            key={row.id}
            id={`feedback-${row.id}`}
            className="border-line flex scroll-mt-6 flex-col gap-2 border-b py-4 last:border-b-0 last:pb-0"
          >
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Stars stars={row.stars} />
              <span className="text-small text-ink-2">{formatDate(row.createdAt, country)}</span>
            </span>
            {row.chips.length > 0 ? (
              <p className="text-small text-ink-2">{row.chips.map((c) => c.label).join(" · ")}</p>
            ) : null}
            {row.note ? (
              <p dir="auto" className={WORDS}>
                {row.note}
              </p>
            ) : null}
            {row.reply ? (
              // A quote, not a notice: `.m-note`'s warning tint would make a kind reply read like an alert (P3-A
              // close). The gold rule is the reference's quote mark.
              <div
                className="bg-surface-2 flex flex-col gap-1 rounded-md px-4 py-3 shadow-[inset_3px_0_0_var(--gold-deep)]"
                data-testid="own-feedback-reply"
              >
                <p className="text-small font-semibold">
                  {shopName} replied ·{" "}
                  <span className="whitespace-nowrap">{formatDate(row.reply.at, country)}</span>
                </p>
                <p dir="auto" className={WORDS}>
                  {row.reply.body}
                </p>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
