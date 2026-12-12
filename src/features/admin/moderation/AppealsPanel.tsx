import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { chipClasses } from "@/components/ui/chip-classes";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatDateTime } from "@/lib/format-date";
import { encodeCursor } from "@/lib/page-cursor";
import type { AppealsPage } from "@/server/services/moderation-queue";
import { AppealDecision } from "./AppealDecision";
import { actionLabel, appealsHref, kindLabel, MODERATION_PATH } from "./view";
import type { ModerationParams } from "./params";

const STATUS: Readonly<Record<"open" | "granted" | "denied", string>> = {
  open: "Waiting",
  granted: "Granted",
  denied: "Refused",
};

/**
 * The Appeals tab (P4-04 plan §4.2, D5): open appeals oldest first, each with the appealed decision, its reason and
 * the seller's words, and Grant / Refuse; a decision of the viewer's own says another moderator should decide it.
 * Decided appeals newest first. Keyset pages.
 */
export function AppealsPanel({
  page,
  params,
}: {
  page: AppealsPage;
  params: ModerationParams;
}): React.JSX.Element {
  const open = params.status === "open";
  return (
    <div className="flex flex-col gap-4" data-testid="moderation-appeals">
      <nav aria-label="Appeal filters" className="flex flex-wrap gap-2">
        <Link
          href={appealsHref("open")}
          className={chipClasses(open)}
          aria-current={open ? "page" : undefined}
        >
          Waiting ({page.counts.appeals})
        </Link>
        <Link
          href={appealsHref("decided")}
          className={chipClasses(!open)}
          aria-current={open ? undefined : "page"}
          data-testid="appeals-decided"
        >
          Decided
        </Link>
      </nav>
      {page.items.length === 0 ? (
        <Card data-testid="appeals-empty">
          <EmptyState
            title={open ? "No appeals waiting" : "No appeals decided yet"}
            message="A seller can appeal a removal, warning or suspension within 30 days."
          />
        </Card>
      ) : (
        <ul aria-label="Appeals" className="flex flex-col gap-3">
          {page.items.map((a) => {
            const title = a.title ?? "No longer available";
            return (
              <li key={a.id} data-testid="appeal-item" data-appeal-id={a.id}>
                <Card className="flex flex-col gap-3 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{kindLabel(a.itemKind)}</Badge>
                    <Badge tone={a.status === "open" ? "warning" : "closed"}>
                      {STATUS[a.status]}
                    </Badge>
                  </div>
                  <Link
                    href={`${MODERATION_PATH}/${a.itemId}`}
                    className="font-semibold [overflow-wrap:anywhere] underline-offset-2 hover:underline"
                    data-testid="appeal-item-link"
                  >
                    {title}
                  </Link>
                  <dl className="text-small grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
                    <dt className="text-ink-2">Decision</dt>
                    <dd>
                      {actionLabel(a.action)} {formatDateTime(a.actionAt)}
                      {a.actorName ? ` by ${a.actorName}` : ""}
                    </dd>
                    <dt className="text-ink-2">Reason</dt>
                    <dd className="[overflow-wrap:anywhere]">{a.actionReason ?? "—"}</dd>
                    <dt className="text-ink-2">Appealed</dt>
                    <dd>{formatDateTime(a.createdAt)}</dd>
                  </dl>
                  <blockquote
                    className="border-line text-body border-l-2 pl-3 [overflow-wrap:anywhere] whitespace-pre-line"
                    data-testid="appeal-text"
                  >
                    {a.text}
                  </blockquote>
                  {a.status === "open" ? (
                    <AppealDecision appealId={a.id} title={title} mine={a.mine} />
                  ) : null}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      {page.next || params.before ? (
        <nav aria-label="Pages" className="flex flex-wrap justify-between gap-2">
          {params.before ? (
            <Link href={appealsHref(params.status)} className="text-small font-semibold underline">
              Back to the start
            </Link>
          ) : (
            <span />
          )}
          {page.next ? (
            <Link
              href={appealsHref(params.status, encodeCursor(page.next))}
              className="text-small font-semibold underline"
            >
              Show more
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
