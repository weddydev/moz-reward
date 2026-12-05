"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { type Column, Table } from "@/components/ui/Table";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { failedJobAction } from "./actions";
import type { FailedJobView } from "./ops-view";

/**
 * Failed jobs on the System page (P2-15 step D): every dead letter, newest first, with Retry (only a `failed` row
 * whose data wasn't erased) and Discard (only a `failed` row). The worker does the rest; the row shows "Retrying"
 * until the job reports back. Below lg each job is a card, so Retry and Discard stay on screen at 320 (P2-C close D2).
 */
export function FailedJobsTable({
  rows,
  olderHref,
}: {
  rows: ReadonlyArray<FailedJobView>;
  olderHref: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (row: FailedJobView, action: "retry" | "discard"): Promise<void> => {
    setBusy(`${row.id}:${action}`);
    try {
      const res = await failedJobAction({ failedJobId: row.id, action });
      if (!res.ok) {
        toast(res.error.message, "error");
      } else {
        toast(action === "retry" ? `Retrying ${row.job}.` : `${row.job} discarded.`, "success");
      }
      router.refresh();
    } catch {
      toast(networkErrorMessage(), "error");
    } finally {
      setBusy(null);
    }
  };

  const status = (r: FailedJobView): React.JSX.Element => (
    <span data-testid="failed-job-status">
      <Badge tone={r.tone}>{r.statusLabel}</Badge>
    </span>
  );
  const attempts = (r: FailedJobView): string =>
    r.retries > 0 ? `${String(r.attempts)} (${String(r.retries)} retried)` : String(r.attempts);
  const actions = (r: FailedJobView): React.JSX.Element =>
    r.canDiscard ? (
      <span className="flex justify-end gap-2">
        {r.canRetry ? (
          <Button
            variant="orbit"
            size={46}
            loading={busy === `${r.id}:retry`}
            disabled={busy !== null}
            onClick={() => void act(r, "retry")}
            data-testid="failed-job-retry"
          >
            Retry
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size={46}
          loading={busy === `${r.id}:discard`}
          disabled={busy !== null}
          onClick={() => void act(r, "discard")}
          data-testid="failed-job-discard"
        >
          Discard
        </Button>
      </span>
    ) : (
      <span className="text-small text-ink-2">–</span>
    );

  const columns: ReadonlyArray<Column<FailedJobView>> = [
    {
      key: "job",
      header: "Job",
      cell: (r) => (
        // A floor on the column, so a narrow desktop window never breaks the name every few letters.
        <span className="flex min-w-48 flex-col gap-1">
          <span className="font-semibold [overflow-wrap:anywhere]">{r.job}</span>
          <span className="text-small text-ink-2 [overflow-wrap:anywhere]">{r.error}</span>
          {r.note ? <span className="text-small text-ink-2">{r.note}</span> : null}
        </span>
      ),
    },
    { key: "failedAt", header: "Failed", cell: (r) => r.failedAt },
    {
      key: "attempts",
      header: "Attempts",
      align: "right",
      numeric: true,
      cell: (r) => attempts(r),
    },
    {
      key: "status",
      header: "Status",
      cell: (r) => status(r),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      cell: (r) => actions(r),
    },
  ];

  const empty = <p className="text-small text-ink-2 p-4">No failed jobs. Nothing to retry.</p>;

  return (
    <div className="flex flex-col gap-2" data-testid="failed-jobs">
      {desktop ? (
        <Table
          caption="Failed jobs"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          rowAttrs={() => ({ "data-testid": "failed-job-row" })}
          empty={empty}
        />
      ) : (
        // The table's caption names the section from lg; on a phone the same visible title and region name do,
        // so the cards (or the empty card) never sit untitled on the page (P2-C close D2).
        <section aria-labelledby="failed-jobs-title" className="flex flex-col gap-2">
          <p id="failed-jobs-title" className="text-small font-semibold">
            Failed jobs
          </p>
          {rows.length === 0 ? (
            <Card>{empty}</Card>
          ) : (
            // Server-rendered for every width: inert until hydrated, so Retry or Discard is never tapped before
            // React owns it, or on a desktop before the table replaces the cards (KI-321).
            <ul
              className="flex flex-col gap-3"
              inert={!hydrated}
              data-hydrating={hydrated ? undefined : ""}
            >
              {rows.map((r) => (
                <li key={r.id} data-testid="failed-job-row">
                  <Card className="flex flex-col gap-3 p-4">
                    <div className="flex items-start gap-3">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-semibold [overflow-wrap:anywhere]">{r.job}</span>
                        <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                          {r.error}
                        </span>
                        {r.note ? <span className="text-small text-ink-2">{r.note}</span> : null}
                        <span className="text-small text-ink-2 tabular-nums">
                          Failed {r.failedAt} · {attempts(r)} attempts
                        </span>
                      </div>
                      <span className="shrink-0">{status(r)}</span>
                    </div>
                    {r.canDiscard ? actions(r) : null}
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {olderHref ? (
        <a
          className="text-small pressable hit-44 self-end font-semibold underline underline-offset-2"
          href={olderHref}
        >
          Older failed jobs
        </a>
      ) : null}
    </div>
  );
}
