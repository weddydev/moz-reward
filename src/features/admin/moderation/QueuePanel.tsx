import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { chipClasses } from "@/components/ui/chip-classes";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { formatDateTime } from "@/lib/format-date";
import { MODERATION_ITEM_KINDS, REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";
import { encodeCursor } from "@/lib/page-cursor";
import type { QueuePage } from "@/server/services/moderation-queue";
import { OpenByLink } from "./OpenByLink";
import { kindLabel, MODERATION_PATH, queueHref, slaBadge, sourceLabel } from "./view";
import type { ModerationParams } from "./params";

const TONE = { ok: "neutral", warning: "warning", danger: "danger" } as const;

/**
 * The Queue tab (P4-04 plan §4.2): open items soonest-due first with their SLA left (or overdue), kind, source,
 * matched terms and report count; filters by kind, open/decided and "past 48 hours"; keyset pages. Every row opens
 * the item's review page. Server-rendered: links only, plus the "Open by link" form.
 */
export function QueuePanel({
  page,
  params,
  now,
}: {
  page: QueuePage;
  params: ModerationParams;
  now: Date;
}): React.JSX.Element {
  const f = { kind: params.kind, status: params.status, breached: params.breached };
  const chip = (href: string, label: string, selected: boolean, testId: string) => (
    <Link
      href={href}
      className={chipClasses(selected)}
      aria-current={selected ? "page" : undefined}
      data-testid={testId}
    >
      {label}
    </Link>
  );
  return (
    <div className="flex flex-col gap-4" data-testid="moderation-queue">
      <OpenByLink />
      <nav aria-label="Queue filters" className="flex flex-col gap-2">
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pt-0.5 pb-1">
          {chip(queueHref({ ...f, kind: null }), "All", params.kind === null, "queue-kind-all")}
          {MODERATION_ITEM_KINDS.map((k) => (
            <span key={k} className="contents">
              {chip(
                queueHref({ ...f, kind: k }),
                kindLabel(k),
                params.kind === k,
                `queue-kind-${k}`,
              )}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {chip(
            queueHref({ ...f, status: "open" }),
            "Open",
            params.status === "open" && !params.breached,
            "queue-open",
          )}
          {chip(
            queueHref({ ...f, status: "open", breached: true }),
            `Past ${String(REPORT_REVIEW_HOURS)} hours (${String(page.counts.breached)})`,
            params.breached,
            "queue-breached",
          )}
          {chip(
            queueHref({ ...f, status: "decided", breached: false }),
            "Decided",
            params.status === "decided",
            "queue-decided",
          )}
        </div>
      </nav>
      {page.items.length === 0 ? (
        <Card data-testid="queue-empty">
          <EmptyState
            title={params.status === "decided" ? "Nothing decided yet" : "Nothing to review"}
            message={
              params.status === "decided"
                ? "Decided items show here, newest first."
                : "Reports, keyword holds and new sellers' first listings show here."
            }
          />
        </Card>
      ) : (
        <ul aria-label="Moderation queue" className="flex flex-col gap-3">
          {page.items.map((i) => {
            const sla = i.status === "open" ? slaBadge(i.slaDueAt, now) : null;
            return (
              <li key={i.id} data-testid="queue-item" data-item-id={i.id} data-kind={i.kind}>
                <Link
                  href={`${MODERATION_PATH}/${i.id}`}
                  className="pressable block rounded-[24px]"
                  data-testid="queue-item-link"
                >
                  <Card className="flex items-start gap-3 p-4">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge>{kindLabel(i.kind)}</Badge>
                        {sla ? (
                          <Badge tone={TONE[sla.tone]} data-testid="queue-item-sla">
                            {sla.text}
                          </Badge>
                        ) : (
                          <Badge tone="closed">
                            Decided {i.decidedAt ? formatDateTime(i.decidedAt) : ""}
                          </Badge>
                        )}
                      </div>
                      <span className="font-semibold [overflow-wrap:anywhere]">
                        {i.title ?? "No longer available"}
                      </span>
                      <span className="text-small text-ink-2">
                        {sourceLabel(i.source)}
                        {i.reports > 0
                          ? ` · ${String(i.reports)} ${i.reports === 1 ? "report" : "reports"}`
                          : ""}
                        {i.matchedTerms.length > 0
                          ? ` · Matched: ${i.matchedTerms.join(", ")}`
                          : ""}
                      </span>
                    </div>
                    <Icon icon={ChevronRight} className="text-ink-2 mt-1 shrink-0" />
                  </Card>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {page.next || params.before ? (
        <nav aria-label="Pages" className="flex flex-wrap justify-between gap-2">
          {params.before ? (
            <Link href={queueHref(f)} className="text-small font-semibold underline">
              Back to the start
            </Link>
          ) : (
            <span />
          )}
          {page.next ? (
            <Link
              href={queueHref(f, encodeCursor(page.next))}
              className="text-small font-semibold underline"
              data-testid="queue-next"
            >
              Show more
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
