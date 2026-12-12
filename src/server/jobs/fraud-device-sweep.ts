import "server-only";
import { ukDayKey, ukMonthKey, windowEntityId } from "@/lib/fraud/entity";
import {
  deviceSignalCapReached,
  FRAUD_LIMITS,
  FRAUD_RULES,
  tooManyDeviceAccounts,
} from "@/lib/fraud/rules";
import { londonDayStart } from "@/lib/time";
import {
  deviceAccountsSeen,
  newDeviceSignals,
  signalsFirstSeenBetween,
} from "@/server/auth/device-signal";
import { systemScope } from "@/server/authz/scope";
import { transaction } from "@/server/repos/_base";
import { type NewFraudFlag, readFraudCursor, writeFraudCursor } from "@/server/repos/fraud";
import { alertFlags, type FraudJobDeps, realertStaleFlags, recordFlags } from "./fraud-flags";

/** The sweep's `fraud_cursors` row. */
export const FRAUD_DEVICE_SWEEP = "fraud-device";
/** Signals per run (plan §5: the sweep processes ≤ 500 signals per run). */
export const FRAUD_DEVICE_BATCH = 500;
/**
 * The settle margin (P4-C close, code review MEDIUM 5): only signals first seen more than this long ago are read, so
 * a capture transaction that commits late is never left behind the bookmark (`newDeviceSignals`).
 */
export const FRAUD_DEVICE_SETTLE_MS = 30_000;

const SCOPE = systemScope("worker: the device sweep (many accounts per device, daily signal cap)");
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type DeviceSweepResult = { processed: number; flagged: number; realerted: number };

/**
 * `scheduled:fraud-device` (P4-08 rules 6 and 6b, plan §2; design check S2, S3, S8), every 5 minutes under
 * `timedSweep` (one `system.sweep` audit row with these counts when it processed anything). Reads the signals first
 * seen since its `fraud_cursors` bookmark, oldest first, at most {@link FRAUD_DEVICE_BATCH}, then:
 *  - rule 6: for each device key a new customer sign-in used (browser family + IP hash, or the fingerprint + IP hash
 *    once switched on, H1), the customer accounts signed in on it in 30 days (`device_accounts_seen`: in-shop captures
 *    and unknown IPs never count); more than 3 → `device_many_accounts`, one flag per key and UK month (low; medium
 *    from 8). The key's hashes only feed the entity id's own hash: no hash is in the flag.
 *  - rule 6b: for each user and UK day with a new signal, that day's signals (the signal's own day, not the sweep's:
 *    a run after midnight or a backlog still counts yesterday's 50th; P4-C close); the 50th (the definer's cap; later
 *    ones are dropped) → `device_signal_cap`, one flag per user and UK day.
 * Only signals older than {@link FRAUD_DEVICE_SETTLE_MS} are read (P4-C close). Flags and the bookmark move in one
 * transaction; then each new flag raises its `fraud.flag` alert (C-101). Last, the re-alert pass (P4-C close): flags
 * whose alert never went out (`realertStaleFlags`), whether or not there were signals.
 */
export async function sweepDeviceSignals(
  deps: FraudJobDeps & {
    batch?: number;
    now?: Date;
    settleMs?: number;
    realertBatch?: number;
  } = {},
): Promise<DeviceSweepResult> {
  const signals = await sweepSignals(deps);
  const realerted = await realertStaleFlags(SCOPE, {
    ...(deps.alerter ? { alerter: deps.alerter } : {}),
    ...(deps.realertBatch !== undefined ? { batch: deps.realertBatch } : {}),
  });
  return { ...signals, realerted };
}

async function sweepSignals(
  deps: FraudJobDeps & { batch?: number; now?: Date; settleMs?: number },
): Promise<{ processed: number; flagged: number }> {
  const now = deps.now ?? new Date();
  const after = await readFraudCursor(SCOPE, FRAUD_DEVICE_SWEEP);
  const batch = await newDeviceSignals(
    SCOPE,
    after,
    deps.batch ?? FRAUD_DEVICE_BATCH,
    deps.settleMs ?? FRAUD_DEVICE_SETTLE_MS,
  );
  const last = batch.at(-1);
  if (!last) return { processed: 0, flagged: 0 };

  const flags: NewFraudFlag[] = [];
  const ukMonth = ukMonthKey(now);
  const since = new Date(now.getTime() - FRAUD_LIMITS.deviceAccountsWindowDays * DAY_MS);
  const keys = new Map<
    string,
    { kind: "browser" | "fp"; browser: string; fpHash: Buffer | null; ipHash: Buffer }
  >();
  for (const s of batch) {
    if (s.source !== "sign_in" || s.scopeKind !== "customer" || !s.ipHash) continue;
    const kind = s.fpHash ? "fp" : "browser";
    const id = kind === "fp" ? (s.fpHash?.toString("hex") ?? "") : s.browser;
    keys.set(`${kind}:${id}:${s.ipHash.toString("hex")}`, {
      kind,
      browser: s.browser,
      fpHash: s.fpHash,
      ipHash: s.ipHash,
    });
  }
  for (const key of keys.values()) {
    const accounts = await deviceAccountsSeen(SCOPE, key, since);
    if (!tooManyDeviceAccounts(accounts)) continue;
    const id = key.kind === "fp" ? (key.fpHash?.toString("hex") ?? "") : key.browser;
    flags.push({
      rule: FRAUD_RULES.deviceManyAccounts,
      entity: "device_month",
      entityId: windowEntityId("device_month", [key.kind, id, key.ipHash.toString("hex"), ukMonth]),
      details: { keyKind: key.kind, accounts, ukMonth },
    });
  }

  const userDays = new Map<string, { userId: string; ukDay: string; at: Date }>();
  for (const s of batch) {
    const ukDay = ukDayKey(s.seenAt);
    userDays.set(`${s.userId}:${ukDay}`, { userId: s.userId, ukDay, at: s.seenAt });
  }
  for (const { userId, ukDay, at } of userDays.values()) {
    const dayStart = londonDayStart(at);
    // 36 h on is always inside the next UK day (days are 23 to 25 h), so its start ends this one.
    const dayEnd = londonDayStart(new Date(dayStart.getTime() + 36 * HOUR_MS));
    const rows = await signalsFirstSeenBetween(SCOPE, userId, dayStart, dayEnd);
    if (!deviceSignalCapReached(rows)) continue;
    flags.push({
      rule: FRAUD_RULES.deviceSignalCap,
      entity: "user_day",
      entityId: windowEntityId("user_day", [userId, ukDay]),
      details: { userId, ukDay, rows },
    });
  }

  const created = await transaction(SCOPE, async (tx) => {
    const fresh = await recordFlags(
      SCOPE,
      flags,
      {
        audit: (f) => ({
          action: "fraud_flag.raise_device",
          entity: f.entity,
          entityId: f.entityId,
          meta: { rule: f.rule },
        }),
      },
      tx,
    );
    await writeFraudCursor(
      SCOPE,
      FRAUD_DEVICE_SWEEP,
      { createdAt: last.firstSeenAt, id: last.id },
      tx,
    );
    return fresh;
  });
  await alertFlags(SCOPE, flags, deps);
  return { processed: batch.length, flagged: created.length };
}
