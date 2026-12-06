import "server-only";
import { log } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";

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
  kind: "announcement" | "offer_notice",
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
