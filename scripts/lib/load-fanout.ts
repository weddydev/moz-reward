import "server-only";
import { sql } from "drizzle-orm";
import { scheduleAnnouncementInput } from "@/features/announcements/input";
import { inJobProcess, mintShopScope, type ShopScope } from "@/server/authz/scope";
import { dbAs, type Transaction } from "@/server/db/client";
import {
  LOAD_FANOUT_OWNER_INDEX,
  LOAD_FANOUT_SHOP_INDEX,
  loadId,
  loadShopId,
} from "@/server/db/load-seed";
import { env } from "@/server/env";
import { transaction } from "@/server/repos/_base";
import { memberAcceptsMarketing } from "@/server/repos/marketing";
import { scheduleAnnouncement } from "@/server/services/announcements";
import {
  FANOUT_LIMIT_MS,
  FANOUT_POLL_MS,
  FANOUT_STOP_MS,
  type FanoutSnapshot,
  fanoutOver,
  fanoutVerdict,
  formatMs,
  progressLine,
  resultLines,
} from "./load-fanout-verdict";
import type { LoadSeedIo } from "./load-seed-main";

/**
 * The fan-out timer (P3-14 criterion 4; DECISIONS 9 Dec "P3-14 fan-out timer"): `load-seed fanout`, in the worker
 * container after `seed --fanout 10000`. CLI-only, like load-sessions.ts (nothing under `src/` imports it; a unit test
 * proves it), and behind the CLI's gate (`APP_ENV=staging` + `LOAD_SEED_ALLOWED=1`).
 *
 * 1. Sends one announcement "now" as the fan-out shop's owner through the real service (`scheduleAnnouncement`: the
 *    action's input schema, plan wall, notice cap, audit row and outbox row), in an owner-scoped transaction under RLS,
 *    so the database re-checks the live owner row on every statement. The running worker's relay and
 *    `notifications:announcement` job do the fan-out, exactly as for a real shop.
 * 2. Polls read-only (a READ ONLY transaction as moz_worker) every 5 s until the announcement is sent and every push
 *    job it made is settled, or 15 min have passed; prints elapsed time, inbox rows, push jobs, email outbox rows and
 *    PASS/FAIL against 10 min. Counts only: never an id, name or email.
 */

/** The environments where the timer may act as the fan-out owner (never production; the CLI refuses all but staging). */
const FANOUT_ENVS: ReadonlySet<string> = new Set(["staging", "test"]);

/**
 * The fan-out shop's owner. No argument: it always names that one load shop and its load owner, so no caller can point
 * it elsewhere. Throws outside staging/test and in any process but the worker. The scope carries no session or second factor:
 * RLS (`app_in_shop()`) re-checks the owner's live team row on every statement, so with no seed it writes nothing.
 * Module-private: its one caller is `sendFanoutAnnouncement`, so the one announcement send is all it can do (security
 * review L1; a unit test pins it).
 */
function fanoutOwnerScope(): ShopScope {
  const appEnv = env().APP_ENV;
  if (!FANOUT_ENVS.has(appEnv))
    throw new Error(`the fan-out owner scope is for staging and tests only (APP_ENV=${appEnv})`);
  if (!inJobProcess()) throw new Error("the fan-out timer runs in the worker only");
  return mintShopScope({
    userId: loadId("staff", LOAD_FANOUT_OWNER_INDEX),
    shopId: loadShopId(LOAD_FANOUT_SHOP_INDEX),
    role: "owner",
  });
}

/** The timer's reads: one READ ONLY transaction each, as moz_worker (counts across the fan-out shop's members). */
const readOnly = <T>(fn: (q: Transaction) => Promise<T>): Promise<T> =>
  dbAs("system").transaction(fn, { accessMode: "read only" });

/** Members the announcement should reach: the send's own consent predicate (offers, all ages), now. */
export async function fanoutAudience(): Promise<number> {
  const shopId = loadShopId(LOAD_FANOUT_SHOP_INDEX);
  return readOnly(async (q) => {
    const [row] = [
      ...(await q.execute<{ n: string }>(sql`
        SELECT count(*) AS n FROM memberships m
         WHERE m.shop_id = ${shopId}::uuid AND ${memberAcceptsMarketing(false, "offers")}`)),
    ];
    return Number(row?.n ?? 0);
  });
}

/** One read-only poll of the announcement, its inbox rows and the outbox rows written since it was created. */
export async function fanoutSnapshot(announcementId: string): Promise<FanoutSnapshot> {
  const shopId = loadShopId(LOAD_FANOUT_SHOP_INDEX);
  return readOnly(async (q) => {
    const [row] = [
      ...(await q.execute<{
        status: string;
        recipients: number;
        inbox: string;
        inbox_ms: string | null;
        push_jobs: string;
        push_settled: string;
        push_deferred: string;
        email_rows: string;
      }>(sql`
        WITH a AS (SELECT status, recipient_count, created_at FROM announcements WHERE id = ${announcementId}::uuid),
        inbox AS (
          SELECT count(*) AS n, max(x.created_at) AS last FROM notifications x, a
           WHERE x.created_at >= a.created_at AND x.shop_id = ${shopId}::uuid AND x.type = 'announcement'
             AND x.payload->>'announcementId' = ${announcementId}),
        jobs AS (
          SELECT o.* FROM outbox o, a WHERE o.created_at >= a.created_at)
        SELECT a.status, a.recipient_count AS recipients, inbox.n AS inbox,
               (extract(epoch FROM inbox.last - a.created_at) * 1000)::bigint AS inbox_ms,
               (SELECT count(*) FROM jobs WHERE queue = 'notifications' AND job_name = 'push-system') AS push_jobs,
               (SELECT count(*) FROM jobs WHERE queue = 'notifications' AND job_name = 'push-system'
                  AND (completed_at IS NOT NULL OR failed_at IS NOT NULL OR deferred_until IS NOT NULL)) AS push_settled,
               (SELECT count(*) FROM jobs WHERE queue = 'notifications' AND job_name = 'push-system'
                  AND completed_at IS NULL AND failed_at IS NULL AND deferred_until IS NOT NULL) AS push_deferred,
               (SELECT count(*) FROM jobs WHERE queue = 'email') AS email_rows
          FROM a, inbox`)),
    ];
    if (!row)
      return {
        status: "missing",
        recipients: 0,
        inbox: 0,
        pushJobs: 0,
        pushSettled: 0,
        pushDeferred: 0,
        emailRows: 0,
        inboxMs: null,
      };
    return {
      status: row.status,
      recipients: row.recipients,
      inbox: Number(row.inbox),
      pushJobs: Number(row.push_jobs),
      pushSettled: Number(row.push_settled),
      pushDeferred: Number(row.push_deferred),
      emailRows: Number(row.email_rows),
      inboxMs: row.inbox_ms === null ? null : Number(row.inbox_ms),
    };
  });
}

/** Sends the fan-out announcement now, as the owner, through the service (what the action's handler runs). */
export async function sendFanoutAnnouncement(): Promise<string> {
  const scope = fanoutOwnerScope();
  const { shopId: _shop, ...input } = scheduleAnnouncementInput.parse({
    shopId: scope.shopId,
    title: "Load test: fan-out",
    body: "Staging load test (P3-14). Please ignore this message.",
    offerId: null,
    adultsOnly: false,
    when: { kind: "now" },
  });
  const { announcementId } = await transaction(scope, (tx) =>
    scheduleAnnouncement(scope, { ...input, ip: "127.0.0.1" }, tx),
  );
  return announcementId;
}

export type FanoutDeps = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  stopMs?: number;
  limitMs?: number;
};

/** `load-seed fanout`: 0 PASS, 1 FAIL (a throw = failed before or during the send; safe to run again after `remove` + seed). */
export async function runFanout(io: LoadSeedIo, deps: FanoutDeps = {}): Promise<number> {
  const now = deps.now ?? (() => performance.now());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = deps.pollMs ?? FANOUT_POLL_MS;
  const stopMs = deps.stopMs ?? FANOUT_STOP_MS;
  const limitMs = deps.limitMs ?? FANOUT_LIMIT_MS;

  const expected = await fanoutAudience();
  if (expected < 1) {
    io.error(
      "load-fanout: the fan-out shop has no opted-in member: run `seed --fanout <members>` first",
    );
    return 1;
  }
  io.log(`load-fanout: sending one announcement to ${String(expected)} members`);
  const started = now();
  const announcementId = await sendFanoutAnnouncement();
  for (let poll = 0; ; poll++) {
    const snap = await fanoutSnapshot(announcementId);
    const elapsed = now() - started;
    const over = fanoutOver(snap);
    if (over || elapsed >= stopMs) {
      // Not over implies not sent or a push job unsettled, so the verdict already fails; the stop says why it ended.
      const verdict = fanoutVerdict(snap, expected, elapsed, limitMs);
      if (!over) verdict.reasons.push(`not over after ${formatMs(stopMs)}: stopped polling`);
      for (const line of resultLines(snap, expected, elapsed, verdict)) io.log(line);
      return verdict.pass ? 0 : 1;
    }
    // One progress line every 30 s (every poll would be 180 lines at the hard stop).
    if (poll % Math.max(1, Math.round(30_000 / pollMs)) === 0)
      io.log(progressLine(snap, elapsed, expected));
    await sleep(pollMs);
  }
}
