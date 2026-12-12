import "server-only";
import { checkSendTime, parseUkSendTime } from "@/lib/announcements";
import { broadcastHash } from "@/lib/broadcast-hash";
import {
  BROADCAST_MESSAGES as M,
  BROADCAST_TEXT,
  type BroadcastDraft,
  type BroadcastDraftInput,
  broadcastDraft,
} from "@/lib/broadcast-text";
import { newId } from "@/lib/id";
import { effectiveShopStatus, planAllows } from "@/lib/plan-state";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope, ShopReadScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { notifyCounted } from "@/server/notifications/notify";
import { MAX_TARGETS } from "@/server/realtime/publish";
import { transaction } from "@/server/repos/_base";
import {
  type BroadcastBanner,
  type BroadcastRow,
  broadcastRecipients,
  broadcastShopPage,
  cancelBroadcastRow,
  countWaitingBroadcasts,
  dueBroadcastIds,
  insertBroadcast,
  insertBroadcastShops,
  listBroadcasts,
  lockBroadcastCreate,
  lockBroadcastForCancel,
  lockBroadcastForSend,
  readBroadcastBanner,
  updateBroadcastSend,
} from "@/server/repos/broadcasts";
import { opsAlert } from "@/server/security/alert";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "./audit";
import { isEnabled } from "./flags";
import { type NoticeSweepRun, sendInPages, sweepNotices } from "./notice-sweep";

/**
 * Platform broadcasts (P4-09; PRODUCT §16; plan docs/plans/p4-09.md §2 decision 7, §4, §10). An admin owner composes
 * a short plain-text notice; it goes to every active shop's team (inbox + push, never email) and shows as a banner on
 * the shop dashboard until `show_until`. Walls for a hijacked owner session (MUST 7, SHOULD 8, SHOULD 11): a TOTP
 * step-up bound to the exact content, 10 a day per admin (fails closed), at most 5 waiting at once (counted under a
 * lock), no link-like text, an ops alert on every one, and any admin owner may cancel before it sends.
 *
 * The send (`sendBroadcast`) is the only path that writes a broadcast's notices (NOTE 17): page by page, each page one
 * transaction holding the row lock, shops in id order from SQL (MUST 4), the cursor and counts on the row, so a
 * retried, doubled or crashed send carries on and nobody gets it twice. The `broadcasts_paused` flag stops it all
 * (NOTE 18).
 */

/** Broadcasts an admin owner may create per day (SECURITY §6). */
export const BROADCAST_CREATE_LIMIT = { max: 10, windowSec: 24 * 60 * 60 } as const;
/** Shops per page of a send (one transaction each). */
export const BROADCAST_PAGE = 100;
/** Rows the admin page lists. */
export const BROADCAST_LIST_ROWS = 50;

const ownerOnly = (scope: AdminScope): void => {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
};

/** The draft as stored (normalised; VALIDATION with the field's message, nothing saved). */
function parseDraft(input: BroadcastDraftInput): BroadcastDraft {
  const parsed = broadcastDraft.safeParse(input);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

/** The step-up's purpose and target for one draft (shared with the step-up action, so they always agree). */
export const broadcastStepUp = (
  input: BroadcastDraftInput,
): { purpose: "broadcast"; broadcastHash: string } => ({
  purpose: "broadcast",
  broadcastHash: broadcastHash(parseDraft(input)),
});

/** When it goes: null = now (the database's time); a valid future UK date and time ≤ 30 days ahead. */
function sendTimeOf(when: BroadcastDraft["when"], now: Date): Date | null {
  if (when.kind === "now") return null;
  const parsed = parseUkSendTime(when.day, when.time);
  const checked = parsed.ok ? checkSendTime(parsed.at, now) : parsed;
  if (!checked.ok) throw new AppError("VALIDATION", checked.message, { when: [checked.message] });
  return checked.at;
}

/**
 * Schedules a broadcast (or sends it now). Refusals save nothing: not an admin owner → FORBIDDEN; a draft its rules
 * refuse (empty, too long, link-like, a time that doesn't exist, has passed or is > 30 days ahead) → VALIDATION; over
 * 10 today → RATE_LIMITED (Redis down: UNAVAILABLE); 5 already waiting → CONFLICT; no step-up grant for this exact
 * content → MFA_REQUIRED. The audit row and, for "Send now", the send job are written in the same transaction; the
 * ops alert goes after it commits.
 */
// admin-scope: an audited insert of one global row, admin owner only, behind a step-up bound to its content
export async function createBroadcast(
  scope: AdminScope,
  input: BroadcastDraftInput & { sessionId: string | undefined; ip: string },
  now: Date = new Date(),
): Promise<{ broadcastId: string; sendAt: Date; showUntil: Date }> {
  ownerOnly(scope);
  const { sessionId, ip, ...raw } = input;
  const draft = parseDraft(raw);
  const sendAt = sendTimeOf(draft.when, now);
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  await limitOrThrow({
    key: `broadcast-create:${scope.userId}`,
    ...BROADCAST_CREATE_LIMIT,
    onError: "closed",
  });
  const id = newId();
  try {
    const created = await transaction(scope, async (tx) => {
      await lockBroadcastCreate(scope, tx);
      if ((await countWaitingBroadcasts(scope, tx)) >= BROADCAST_TEXT.maxScheduled)
        throw new AppError("CONFLICT", M.tooMany);
      const times = await insertBroadcast(scope, tx, {
        id,
        title: draft.title,
        body: draft.body,
        sendAt,
        showDays: draft.showDays,
      });
      await audit(tx, {
        actor: scope,
        action: "broadcast.scheduled",
        entity: "broadcast",
        entityId: id,
        meta: {
          sendAt: times.sendAt.toISOString(),
          showUntil: times.showUntil.toISOString(),
          now: sendAt === null,
        },
        ip,
      });
      // "Send now" goes at once; a scheduled one is picked up by the minute sweep at its time.
      if (sendAt === null)
        await writeOutbox(scope, tx, "notifications", "broadcast", { broadcastId: id });
      // The grant is used up last: no grant, nothing kept.
      const granted = await consumeStepUp({
        sessionId,
        userId: scope.userId,
        purpose: "broadcast",
        broadcastHash: broadcastHash(draft),
      });
      if (!granted) throw new AppError("MFA_REQUIRED", M.stepUp);
      return times;
    });
    opsAlert("broadcast.scheduled", {
      broadcastId: id,
      sendAt: created.sendAt.toISOString(),
      adminId: scope.userId,
    });
    return { broadcastId: id, ...created };
  } catch (err) {
    // The database's second wall (MUST 7) refused text the rules above let through.
    const { code, constraint } = pgError(err);
    if (code === PG.CHECK_VIOLATION && constraint === "broadcasts_plain_text")
      throw new AppError("VALIDATION", M.link);
    throw err;
  }
}

/**
 * Cancels a scheduled broadcast before it sends (any admin owner, MUST 7). The row is locked and its time compared
 * with the database clock inside the lock (SHOULD 9): due, sending or sent → CONFLICT; already cancelled → CONFLICT;
 * unknown → NOT_FOUND. The guard repeats the check with `clock_timestamp()`.
 */
// admin-scope: an audited update of one global row, admin owner only
export async function cancelBroadcast(
  scope: AdminScope,
  input: { broadcastId: string; ip: string },
): Promise<{ status: "cancelled" }> {
  ownerOnly(scope);
  try {
    return await transaction(scope, async (tx) => {
      const row = await lockBroadcastForCancel(scope, tx, input.broadcastId);
      if (!row) throw new AppError("NOT_FOUND", M.notFound);
      if (row.status === "cancelled") throw new AppError("CONFLICT", M.alreadyCancelled);
      if (row.status !== "scheduled" || !row.ahead) throw new AppError("CONFLICT", M.alreadySent);
      if (!(await cancelBroadcastRow(scope, tx, row.id)))
        throw new AppError("CONFLICT", M.alreadySent);
      await audit(tx, {
        actor: scope,
        action: "broadcast.cancelled",
        entity: "broadcast",
        entityId: row.id,
        meta: { sendAt: row.sendAt.toISOString() },
        ip: input.ip,
      });
      return { status: "cancelled" as const };
    });
  } catch (err) {
    // The guard: its send time came between our check and the update (same clock, a microsecond later).
    if (pgError(err).code === PG.NOT_IN_PREREQUISITE_STATE)
      throw new AppError("CONFLICT", M.alreadySent);
    throw err;
  }
}

/** The admin page's list (admin owner only; RLS repeats it). */
// admin-scope: platform broadcasts are global rows with no shop or person data, admin owner only
export async function readBroadcasts(scope: AdminScope): Promise<BroadcastRow[]> {
  ownerOnly(scope);
  return listBroadcasts(scope, BROADCAST_LIST_ROWS);
}

/** The dashboard banner for the scope's shop (team or view-as): title, body and end only. */
export function loadBroadcastBanner(scope: ShopReadScope): Promise<BroadcastBanner | null> {
  return readBroadcastBanner(scope);
}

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
