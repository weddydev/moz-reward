import "server-only";
import { effectiveShopStatus, planAllows } from "@/lib/plan-state";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { notifyCounted } from "@/server/notifications/notify";
import { MAX_TARGETS } from "@/server/realtime/publish";
import {
  type BroadcastRow,
  broadcastRecipients,
  broadcastShopPage,
  dueBroadcastIds,
  insertBroadcastShops,
  lockBroadcastForSend,
  updateBroadcastSend,
} from "@/server/repos/broadcasts";
import { audit } from "./audit";
import { isEnabled } from "./flags";
import { type NoticeSweepRun, sendInPages, sweepNotices } from "./notice-sweep";

/**
 * Platform broadcasts, the send (P4-09; plan docs/plans/p4-09.md §4, §10 MUST 4, MUST 5, SHOULD 10, NOTE 17, NOTE 18):
 * the worker's side of `./broadcasts`. Kept apart so the worker bundle never imports the admin side's step-up (which
 * reaches auth and argon2, KI-352): nothing here may import `@/server/auth/*` or a service that does.
 */

/** Shops per page of a send (one transaction each). */
export const BROADCAST_PAGE = 100;

// ── the send ────────────────────────────────────────────────────────────────────────────────────────────────

export type BroadcastSendResult = {
  status: BroadcastRow["status"] | "missing" | "paused";
  recipients: number;
};

/**
 * Delivers the broadcast to these shops: one `broadcast_shops` row each (a shop already reached isn't again), then
 * one inbox notice per active, unblocked, unerased team member of the shops newly reached, deduped per person across
 * every shop and page (`broadcast:<id>`). Returns the shops newly reached and the notices newly written (SHOULD 10).
 * Also the E2E test hook's way to reach one shop (step H).
 */
export async function deliverToShops(
  scope: SystemScope,
  tx: Transaction,
  b: { id: string; title: string; body: string; sendAt: Date },
  shopIds: readonly string[],
): Promise<{ shops: number; recipients: number }> {
  const reached = await insertBroadcastShops(scope, tx, b.id, shopIds);
  if (reached.length === 0) return { shops: 0, recipients: 0 };
  const people = await broadcastRecipients(scope, tx, reached);
  let recipients = 0;
  for (let i = 0; i < people.length; i += MAX_TARGETS) {
    const { inserted } = await notifyCounted(scope, tx, people.slice(i, i + MAX_TARGETS), {
      type: "broadcast",
      payload: { broadcastId: b.id, title: b.title, body: b.body },
      dedupe: { key: `broadcast:${b.id}`, createdAt: b.sendAt },
    });
    recipients += inserted;
  }
  return { shops: reached.length, recipients };
}

/**
 * Sends one due broadcast, page by page ("Send now" and the minute sweep both land here). Each page: the row lock,
 * re-read; nothing while `broadcasts_paused` is on or unless it is scheduled or sending and due by the database clock;
 * the next 100 shops after the cursor from SQL; those whose effective status the plan matrix lets a broadcast reach
 * (`platform-broadcast`: active, expiring, grace) delivered; the cursor moves to the last id SQL returned, and a page
 * shorter than 100 ends it (sent, audited).
 */
export async function sendBroadcast(
  scope: SystemScope,
  broadcastId: string,
  now: () => Date = () => new Date(),
): Promise<BroadcastSendResult> {
  return sendInPages(scope, async (tx) => {
    if (await isEnabled("broadcasts_paused")) return { done: true, status: "paused" as const };
    const b = await lockBroadcastForSend(scope, tx, broadcastId);
    if (!b) return { done: true, status: "missing" as const };
    if ((b.status !== "scheduled" && b.status !== "sending") || !b.due)
      return { done: true, status: b.status };
    if (b.status === "scheduled") await updateBroadcastSend(scope, tx, b.id, { status: "sending" });
    const page = await broadcastShopPage(scope, tx, b.sendCursor, BROADCAST_PAGE);
    const at = now();
    const reachable = page
      .filter((s) => planAllows("platform-broadcast", effectiveShopStatus(s.status, s.plan, at)))
      .map((s) => s.id);
    const delivered = await deliverToShops(scope, tx, b, reachable);
    const last = page.length < BROADCAST_PAGE;
    await updateBroadcastSend(scope, tx, b.id, {
      status: last ? "sent" : "sending",
      sendCursor: page.at(-1)?.id ?? b.sendCursor,
      addShops: delivered.shops,
      addRecipients: delivered.recipients,
    });
    if (last) {
      await audit(tx, {
        actor: scope,
        action: "broadcast.sent",
        entity: "broadcast",
        entityId: b.id,
        meta: {
          shopsReached: b.shopsReached + delivered.shops,
          recipients: b.recipients + delivered.recipients,
        },
      });
    }
    return {
      done: last,
      status: last ? ("sent" as const) : ("sending" as const),
      sent: delivered.recipients,
    };
  });
}

/** Due broadcasts per sweep run (each sends in full; the rest wait a minute). */
const SWEEP_BATCH = 5;

/**
 * `scheduled:broadcasts-send`, every minute: every broadcast due by the database clock goes out, a send a crash left
 * in progress included (MUST 5); one that fails is reported and retried at the next run. Nothing while paused.
 */
export async function sendDueBroadcasts(
  scope: SystemScope,
): Promise<NoticeSweepRun & { paused: boolean }> {
  if (await isEnabled("broadcasts_paused"))
    return { sent: 0, notSent: 0, recipients: 0, failed: 0, paused: true };
  const ids = await dueBroadcastIds(scope, SWEEP_BATCH);
  const run = await sweepNotices("broadcast", ids, (id) => sendBroadcast(scope, id));
  return { ...run, paused: false };
}
