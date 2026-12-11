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
  signalsFirstSeenSince,
} from "@/server/auth/device-signal";
import { systemScope } from "@/server/authz/scope";
import { transaction } from "@/server/repos/_base";
import { type NewFraudFlag, readFraudCursor, writeFraudCursor } from "@/server/repos/fraud";
import { alertFlags, type FraudJobDeps, recordFlags } from "./fraud-flags";

/** The sweep's `fraud_cursors` row. */
export const FRAUD_DEVICE_SWEEP = "fraud-device";
/** Signals per run (plan §5: the sweep processes ≤ 500 signals per run). */
export const FRAUD_DEVICE_BATCH = 500;

const SCOPE = systemScope("worker: the device sweep (many accounts per device, daily signal cap)");
const DAY_MS = 86_400_000;

export type DeviceSweepResult = { processed: number; flagged: number };

/**
 * `scheduled:fraud-device` (P4-08 rules 6 and 6b, plan §2; design check S2, S3, S8), every 5 minutes under
 * `timedSweep` (one `system.sweep` audit row with these counts when it processed anything). Reads the signals first
 * seen since its `fraud_cursors` bookmark, oldest first, at most {@link FRAUD_DEVICE_BATCH}, then:
 *  - rule 6: for each device key a new customer sign-in used (browser family + IP hash, or the fingerprint + IP hash
 *    once switched on, H1), the customer accounts signed in on it in 30 days (`device_accounts_seen`: in-shop captures
 *    and unknown IPs never count); more than 3 → `device_many_accounts`, one flag per key and UK month (low; medium
 *    from 8). The key's hashes only feed the entity id's own hash: no hash is in the flag.
 *  - rule 6b: for each user with a new signal, the signals first seen today; the 50th (the definer's cap; later ones
 *    are dropped) → `device_signal_cap`, one flag per user and UK day.
 * Flags and the bookmark move in one transaction; then each new flag raises its `fraud.flag` alert (C-101).
 */
export async function sweepDeviceSignals(
  deps: FraudJobDeps & { batch?: number; now?: Date } = {},
): Promise<DeviceSweepResult> {
  const now = deps.now ?? new Date();
  const after = await readFraudCursor(SCOPE, FRAUD_DEVICE_SWEEP);
  const batch = await newDeviceSignals(SCOPE, after, deps.batch ?? FRAUD_DEVICE_BATCH);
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

  const ukDay = ukDayKey(now);
  const dayStart = londonDayStart(now);
  for (const userId of new Set(batch.map((s) => s.userId))) {
    const rows = await signalsFirstSeenSince(SCOPE, userId, dayStart);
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
