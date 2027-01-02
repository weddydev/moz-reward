"use client";

import Link from "next/link";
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
import { StepUpDialog } from "../StepUpDialog";
import {
  discardLikeAction,
  failedJobAction,
  previewDiscardLikeAction,
  stepUpForDiscardLikeAction,
  stepUpForJobRetryAction,
} from "./actions";
import type { FailedJobView } from "./ops-view";

type LikeTarget = { row: FailedJobView; count: number; shownAt: string };

/** "Discard 3 failed pdf:kit jobs with this error?" (fix-qa-1212 M7). */
export const discardLikeQuestion = (job: string, count: number): string =>
  `Discard ${String(count)} failed ${job} ${count === 1 ? "job" : "jobs"} with this error? This can’t be undone. Enter the code from your authenticator app.`;

/** Retrying a mail that carries an account link (P5-14). */
export const retryQuestion = (job: string): string =>
  `Retrying ${job} sends a new link. Enter the code from your authenticator app.`;

/**
 * Failed jobs on the System page (P2-15 step D): every dead letter, newest first, with Retry (only a `failed` row
 * whose data wasn't erased) and Discard (only a `failed` row). The worker does the rest; the row shows "Retrying"
 * until the job reports back. Below lg each job is a card, so Retry and Discard stay on screen at 320 (P2-C close D2).
 * A failed file job also offers "Discard all like this" (fix-qa-1212 M7): the server counts the failed jobs with the
 * same job and error, the owner confirms that number with a code, and at most that many are discarded. Retrying a mail
 * that carries an account link asks for a code first (the server answers MFA_REQUIRED, P5-14).
 */
export function FailedJobsTable({
  rows,
  olderHref,
  older = false,
}: {
  rows: ReadonlyArray<FailedJobView>;
  olderHref: string | null;
  /** This page was opened through "Older failed jobs", so it isn't the newest. */
  older?: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [busy, setBusy] = useState<string | null>(null);
  const [like, setLike] = useState<LikeTarget | null>(null);
  const [retry, setRetry] = useState<FailedJobView | null>(null);

  const askLike = async (row: FailedJobView): Promise<void> => {
    setBusy(`${row.id}:like`);
    try {
      const res = await previewDiscardLikeAction({ failedJobId: row.id });
      if (!res.ok) toast(res.error.message, "error");
      else if (res.data.count === 0) toast("Nothing left to discard. Reload the page.", "info");
      else setLike({ row, count: res.data.count, shownAt: res.data.shownAt });
    } catch {
      toast(networkErrorMessage(), "error");
    } finally {
      setBusy(null);
    }
  };

  const discardLike = async (target: LikeTarget): Promise<void> => {
    const res = await discardLikeAction({
      failedJobId: target.row.id,
      count: target.count,
      shownAt: target.shownAt,
    });
    setLike(null);
    if (!res.ok) toast(res.error.message, "error");
    else
      toast(
        `${String(res.data.discarded)} ${target.row.job} ${res.data.discarded === 1 ? "job" : "jobs"} discarded.`,
        "success",
      );
    router.refresh();
  };

  const act = async (
    row: FailedJobView,
    action: "retry" | "discard",
    confirmed = false,
  ): Promise<void> => {
    setBusy(`${row.id}:${action}`);
    try {
      const res = await failedJobAction({ failedJobId: row.id, action });
      if (!res.ok) {
        if (res.error.code === "MFA_REQUIRED" && !confirmed) {
          setRetry(row);
          return;
        }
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
      <span className="flex flex-wrap justify-end gap-2">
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
        {r.canDiscardLike ? (
          <Button
            variant="ghost"
            size={46}
            loading={busy === `${r.id}:like`}
            disabled={busy !== null}
            onClick={() => void askLike(r)}
            data-testid="failed-job-discard-like"
          >
            Discard all like this
          </Button>
        ) : null}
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
    <div id="failed-jobs" className="flex scroll-mt-20 flex-col gap-2" data-testid="failed-jobs">
      {older ? (
        <p className="text-small text-ink-2">
          Older failed jobs.{" "}
          <Link
            className="pressable hit-44 font-semibold underline underline-offset-2"
            href="/admin/system#failed-jobs"
          >
            Back to the newest
          </Link>
        </p>
      ) : null}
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
      <StepUpDialog
        open={like !== null}
        description={like ? discardLikeQuestion(like.row.job, like.count) : ""}
        confirm="Confirm and discard"
        destructive
        testId="discard-like-step-up"
        verify={(proof) =>
          like
            ? stepUpForDiscardLikeAction({
                failedJobId: like.row.id,
                count: like.count,
                shownAt: like.shownAt,
                ...proof,
              })
            : Promise.resolve({ ok: true, data: null })
        }
        onClose={() => {
          setLike(null);
        }}
        onConfirmed={() => (like ? discardLike(like) : Promise.resolve())}
      />
      <StepUpDialog
        open={retry !== null}
        description={retry ? retryQuestion(retry.job) : ""}
        confirm="Confirm and retry"
        testId="job-retry-step-up"
        verify={(proof) =>
          retry
            ? stepUpForJobRetryAction({ failedJobId: retry.id, ...proof })
            : Promise.resolve({ ok: true, data: null })
        }
        onClose={() => {
          setRetry(null);
        }}
        onConfirmed={async () => {
          if (!retry) return;
          setRetry(null);
          await act(retry, "retry", true);
        }}
      />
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
