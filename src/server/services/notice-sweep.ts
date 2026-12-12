import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { log } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";

/** One minute sweep's counts for announcements or offer notices. */
export type NoticeSweepRun = { sent: number; notSent: number; recipients: number; failed: number };

export const emptyNoticeSweep = (): NoticeSweepRun => ({
  sent: 0,
  notSent: 0,
  recipients: 0,
  failed: 0,
});

/**
 * Sends each due notice on its own (P3-C close M2, ENGINEERING §5 poison isolation): one that throws is logged with
 * its id, reported, counted and skipped until the next sweep, and never stops the ones after it.
 */
export async function sweepNotices(
  kind: "announcement" | "offer_notice" | "broadcast",
  ids: readonly string[],
  send: (id: string) => Promise<{ status: string; recipients: number }>,
): Promise<NoticeSweepRun> {
  const run = emptyNoticeSweep();
  for (const id of ids) {
    try {
      const r = await send(id);
      if (r.status === "sent") run.sent += 1;
      if (r.status === "not_sent") run.notSent += 1;
      run.recipients += r.recipients;
    } catch (err) {
      run.failed += 1;
      log().error({ err, kind, id }, "notice send failed; retried at the next sweep");
      reportUnexpected(err, { where: `announcements-send:${kind}` });
    }
  }
  return run;
}

/** Members per page of a notice send (one notice call, one realtime hint, one push job per transaction). */
export const NOTICE_PAGE = 100;

/** One step of a paged send: whether it is over, the notice's status, and the members reached on this page. */
export type NoticePageStep<S extends string> = { done: boolean; status: S; sent?: number };

/**
 * Sends a notice page by page (P3-C close M3: announcements and offer notices share it). Each step runs in its own
 * transaction, and the step takes the notice's row lock first, so a second worker waits and carries on from the
 * cursor: nobody gets it twice. The members reached add up; the first step that says done ends it.
 */
export async function sendInPages<S extends string>(
  scope: SystemScope,
  step: (tx: Transaction) => Promise<NoticePageStep<S>>,
): Promise<{ status: S; recipients: number }> {
  let recipients = 0;
  for (;;) {
    const s = await transaction(scope, step);
    recipients += s.sent ?? 0;
    if (s.done) return { status: s.status, recipients };
  }
}

/**
 * After a page went out: the row's write (status, cursor, count, sent time on the last page) and the step. A page
 * shorter than `NOTICE_PAGE` is the last; an empty one keeps the cursor where it was.
 */
export function pageProgress(
  page: readonly { membershipId: string }[],
  cursor: string | null,
  sent: number,
  now: Date,
): {
  write: {
    status: "sent" | "sending";
    sendCursor: string | null;
    addRecipients: number;
    sentAt?: Date;
  };
  step: NoticePageStep<"sent" | "sending">;
} {
  const finished = page.length < NOTICE_PAGE;
  const status = finished ? ("sent" as const) : ("sending" as const);
  return {
    write: {
      status,
      sendCursor: page.at(-1)?.membershipId ?? cursor,
      addRecipients: sent,
      ...(finished ? { sentAt: now } : {}),
    },
    step: { done: finished, status, sent },
  };
}
