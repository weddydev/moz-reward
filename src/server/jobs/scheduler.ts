import "server-only";
import { LONDON_TZ } from "@/lib/time";
import { sealEnvelope } from "./envelope";
import { getQueue } from "./queues";
import { DEFAULT_JOB_OPTIONS, jobDef } from "./registry";
import type { JobName, JobPayload, QueueName } from "./registry";

/**
 * Repeatable schedules (P0-04, ARCHITECTURE §6). Definitions live in code; every cron runs in Europe/London so
 * "06:00" means 06:00 UK time across the BST change. Registration is idempotent (upsert by id), so restarts
 * never double-register; only schedules listed in RETIRED_SCHEDULES are removed.
 */
export const SCHEDULE_TZ = LONDON_TZ;

export type ScheduleDef = {
  id: string;
  queue: QueueName;
  name: string;
  pattern: string;
  data: unknown;
};

export function defineSchedule<Q extends QueueName, N extends JobName<Q>>(def: {
  id: string;
  queue: Q;
  name: N;
  pattern: string;
  data: JobPayload<Q, N>;
}): ScheduleDef {
  return def;
}

export const SCHEDULES: readonly ScheduleDef[] = [
  defineSchedule({
    id: "heartbeat",
    queue: "scheduled",
    name: "heartbeat",
    pattern: "* * * * *",
    data: {},
  }),
  defineSchedule({
    id: "outbox-sweep",
    queue: "scheduled",
    name: "outbox-sweep",
    pattern: "* * * * *",
    data: {},
  }),
  defineSchedule({
    id: "partitions-ensure",
    queue: "scheduled",
    name: "partitions-ensure",
    // Daily, quiet hour (Europe/London); a missed day is harmless with 3 months ahead.
    pattern: "17 3 * * *",
    data: {},
  }),
  // P1-11 (PRODUCT §5, §19): every 5 minutes, so a request closes within 5 min of its 24 h and the shop's
  // reminder arrives 30–35 min after the request.
  defineSchedule({
    id: "requests-expire",
    queue: "scheduled",
    name: "requests-expire",
    pattern: "*/5 * * * *",
    data: {},
  }),
  defineSchedule({
    id: "requests-remind",
    queue: "scheduled",
    name: "requests-remind",
    pattern: "*/5 * * * *",
    data: {},
  }),
  // P4-08 rules 6 and 6b: the device sweep (plan §2; a flag within 5 minutes of the sign-in that tripped it).
  defineSchedule({
    id: "fraud-device",
    queue: "scheduled",
    name: "fraud-device",
    pattern: "*/5 * * * *",
    data: {},
  }),
  // P3-08 (PRODUCT §9): scheduled announcements go out within a minute of their UK time.
  defineSchedule({
    id: "announcements-send",
    queue: "scheduled",
    name: "announcements-send",
    pattern: "* * * * *",
    data: {},
  }),
  // P4-09 (PRODUCT §16): scheduled platform broadcasts go out within a minute of their UK time.
  defineSchedule({
    id: "broadcasts-send",
    queue: "scheduled",
    name: "broadcasts-send",
    pattern: "* * * * *",
    data: {},
  }),
  // P3-06 (PRODUCT §8): saved-offer reminders, due 24 h before the end or at 17:00 UK for a Daily Drop.
  defineSchedule({
    id: "offer-reminders",
    queue: "scheduled",
    name: "offer-reminders",
    pattern: "*/10 * * * *",
    data: {},
  }),
  // P3-10 (PRODUCT §10, ARCHITECTURE §6): Suggestions inbox drafts, birthdays at 06:00 and win-back at 06:30 UK time.
  defineSchedule({
    id: "suggestions-birthday",
    queue: "scheduled",
    name: "suggestions-birthday",
    pattern: "0 6 * * *",
    data: {},
  }),
  defineSchedule({
    id: "suggestions-winback",
    queue: "scheduled",
    name: "suggestions-winback",
    pattern: "30 6 * * *",
    data: {},
  }),
  // P3-12 (PRODUCT §10): the monthly recap, on the 1st at 09:00 UK time, for the previous UK calendar month.
  defineSchedule({
    id: "monthly-recap",
    queue: "scheduled",
    name: "monthly-recap",
    pattern: "0 9 1 * *",
    data: {},
  }),
  // P3-12 (PRODUCT §10): the weekly owner email, Mondays at 09:00 UK time, for the week that just ended.
  defineSchedule({
    id: "weekly-owner-email",
    queue: "scheduled",
    name: "weekly-owner-email",
    pattern: "0 9 * * 1",
    data: {},
  }),
  // P2-10 (PRODUCT §15): daily at 07:00 UK time: plan states and renewal reminders (the mail lands in the morning).
  defineSchedule({
    id: "plan-states",
    queue: "scheduled",
    name: "plan-states",
    pattern: "0 7 * * *",
    data: {},
  }),
  // P1-13 (PRODUCT §6): daily at 03:00 UK time (a quiet hour; across the clock change too, Europe/London).
  defineSchedule({
    id: "points-expiry",
    queue: "scheduled",
    name: "points-expiry",
    pattern: "0 3 * * *",
    data: {},
  }),
  // P2-12 (PRODUCT §15, C-99): archive closed shops whose 30 redeem days are over, daily at 03:45 UK time.
  defineSchedule({
    id: "shops-archive",
    queue: "scheduled",
    name: "shops-archive",
    pattern: "45 3 * * *",
    data: {},
  }),
  // P1-17 (TESTING §10): data-integrity reconciliation, daily at 04:00 UK time (after the expiry sweep).
  defineSchedule({
    id: "integrity-check",
    queue: "scheduled",
    name: "integrity-check",
    pattern: "0 4 * * *",
    data: {},
  }),
  // P2-03 (DECISIONS 29 Nov): the Customers page's "Top 10% by spend" snapshot, daily at 03:30 UK time (after the
  // expiry sweep, before the integrity check). Readers use it for 26 hours, then rank live.
  defineSchedule({
    id: "top-spenders",
    queue: "scheduled",
    name: "top-spenders",
    pattern: "30 3 * * *",
    data: {},
  }),
  // P2-03: customer export files are kept 24 hours; stale pending exports are failed (hourly, at :41).
  defineSchedule({
    id: "customer-exports-sweep",
    queue: "scheduled",
    name: "customer-exports-sweep",
    pattern: "41 * * * *",
    data: {},
  }),
  // P2-13: DSAR export files are kept 7 days; stale pending exports are failed and alerted (hourly, at :43).
  defineSchedule({
    id: "dsar-exports-sweep",
    queue: "scheduled",
    name: "dsar-exports-sweep",
    pattern: "43 * * * *",
    data: {},
  }),
  // P5-01: self-service deletions whose erasure job was lost are erased an hour on; near-due ones alert (hourly, :49).
  defineSchedule({
    id: "deletions-backstop",
    queue: "scheduled",
    name: "deletions-backstop",
    pattern: "49 * * * *",
    data: {},
  }),
  // P5-01 (C-314): open data protection complaints within 7 days of their acknowledgement date alert (daily, 08:20 UK).
  defineSchedule({
    id: "complaints-due",
    queue: "scheduled",
    name: "complaints-due",
    pattern: "20 8 * * *",
    data: {},
  }),
  // P2-13: account recoveries past their 72 h hold complete; unconfirmed ones expire (every 15 minutes).
  defineSchedule({
    id: "account-recoveries",
    queue: "scheduled",
    name: "account-recoveries",
    pattern: "7,22,37,52 * * * *",
    data: {},
  }),
  // P2-04: passwords left by staff invites that ended unaccepted (hourly, at :47).
  defineSchedule({
    id: "staff-invites-sweep",
    queue: "scheduled",
    name: "staff-invites-sweep",
    pattern: "47 * * * *",
    data: {},
  }),
  // P2-05: abandoned, stalled, released and past-retention uploads (hourly, at :53).
  defineSchedule({
    id: "uploads-sweep",
    queue: "scheduled",
    name: "uploads-sweep",
    pattern: "53 * * * *",
    data: {},
  }),
  // P2-15 step D: dead letters `retrying` for over 6 h go back to `failed` (hourly, at :29).
  defineSchedule({
    id: "failed-jobs-stuck",
    queue: "scheduled",
    name: "failed-jobs-stuck",
    pattern: "29 * * * *",
    data: {},
  }),
  // P5-12 step C2: R2 and UptimeRobot usage for the free-tier 70% alerts (hourly, at :17).
  defineSchedule({
    id: "provider-usage",
    queue: "scheduled",
    name: "provider-usage",
    pattern: "17 * * * *",
    data: {},
  }),
  // P2-13 step F (COMPLIANCE §2.6): the retention purge, daily at 04:15 UK time (after the integrity check).
  defineSchedule({
    id: "retention",
    queue: "scheduled",
    name: "retention",
    pattern: "15 4 * * *",
    data: {},
  }),
  // P5-07 step C (SECURITY §12): the audit log's finished hours to the write-once bucket (hourly at :12, past the
  // 5-minute margin), and the daily proof that the database still matches it (05:40 UK, after the retention drop).
  defineSchedule({
    id: "audit-export",
    queue: "scheduled",
    name: "audit-export",
    pattern: "12 * * * *",
    data: {},
  }),
  defineSchedule({
    id: "audit-verify",
    queue: "scheduled",
    name: "audit-verify",
    pattern: "40 5 * * *",
    data: {},
  }),
];

/** The schedule's data in the versioned envelope (re-sealed on every start, so a version bump applies). */
function sealed(def: ScheduleDef): unknown {
  const job = jobDef(def.queue, def.name);
  if (!job) throw new Error(`Schedule ${def.id}: unknown job ${def.queue}:${def.name}`);
  return sealEnvelope(job, def.data);
}

/**
 * Schedule ids taken out of code. Only these are removed at start-up (CR-L2): during a rolling deploy or a
 * rollback an older worker starts next to newer code, and "remove whatever isn't in my list" would delete
 * the newer schedules. Add an id here when removing its definition; drop it a release later.
 */
export const RETIRED_SCHEDULES: readonly string[] = [];

/** BullMQ's SchedulerJobIdCollision (-10) message (finished-errors.js). */
const SLOT_TAKEN = "Cannot create job scheduler iteration - job ID already exists";
const SLOT_TRIES = 3;
const SLOT_WAIT_MAX_MS = 2_000;

/**
 * One upsert, riding out the start-up race (KI-247): the worker's queues start before registration, so a run
 * that fires at the boundary can already be taken (active or done) while this upsert, a moment earlier by its
 * own clock, computes that same slot; BullMQ then refuses with SchedulerJobIdCollision and the worker would
 * die at start. The slot is in the past within milliseconds, so wait until just after it and try again
 * (bounded). Every other error, and a slot still taken after the tries, is thrown as before.
 */
async function upsertSchedule(def: ScheduleDef): Promise<void> {
  const queue = getQueue(def.queue);
  for (let attempt = 1; ; attempt++) {
    try {
      await queue.upsertJobScheduler(
        def.id,
        { pattern: def.pattern, tz: SCHEDULE_TZ },
        { name: def.name, data: sealed(def), opts: DEFAULT_JOB_OPTIONS },
      );
      return;
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith(SLOT_TAKEN) || attempt >= SLOT_TRIES) {
        throw err;
      }
      const slot = (await queue.getJobScheduler(def.id))?.next ?? 0;
      const wait = Math.min(Math.max(slot - Date.now(), 0) + 25, SLOT_WAIT_MAX_MS);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

export async function registerSchedules(
  defs: readonly ScheduleDef[] = SCHEDULES,
  retired: readonly string[] = RETIRED_SCHEDULES,
): Promise<{ upserted: string[]; removed: string[]; unknown: string[] }> {
  const ids = new Set(defs.map((d) => d.id));
  if (ids.size !== defs.length) throw new Error("Duplicate schedule id");
  const clash = retired.filter((id) => ids.has(id));
  if (clash.length > 0) throw new Error(`Schedule both defined and retired: ${clash.join(", ")}`);
  const upserted: string[] = [];
  for (const def of defs) {
    await upsertSchedule(def);
    upserted.push(def.id);
  }
  const retiredIds = new Set(retired);
  const removed: string[] = [];
  const unknown: string[] = [];
  for (const queue of new Set<QueueName>(["scheduled", ...defs.map((d) => d.queue)])) {
    for (const existing of await getQueue(queue).getJobSchedulers()) {
      const key = existing.key;
      if (!key || ids.has(key)) continue;
      if (retiredIds.has(key)) {
        await getQueue(queue).removeJobScheduler(key);
        removed.push(key);
      } else {
        // Probably defined by a newer release running alongside this one: leave it alone.
        unknown.push(key);
      }
    }
  }
  return { upserted, removed, unknown };
}
