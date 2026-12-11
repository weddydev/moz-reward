import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { log } from "@/server/log";
import { type Alerter, sharedAlerter } from "@/server/ops/alerts";
import {
  type FlagKey,
  markFlagAlerted,
  type NewFraudFlag,
  recordFraudFlag,
  unalertedFlags,
} from "@/server/repos/fraud";
import { type AuditEntry, audit } from "@/server/services/audit";

/** What a fraud rule job may be given besides its payload (tests pass their own alerter). */
export type FraudJobDeps = { alerter?: Alerter };

/** The audit row of a new flag (its action, entity and ids-only meta). */
type RaiseAudit = (flag: NewFraudFlag) => Omit<AuditEntry, "actorId" | "actorRole">;

/**
 * Records `flags` in the caller's worker transaction, each deduplicated by `(rule, entity, entity_id)` and checked
 * against its rule's allow-list, with one audit row per new flag (`opts.audit`). Returns the new ones.
 */
export async function recordFlags(
  scope: SystemScope,
  flags: readonly NewFraudFlag[],
  opts: { audit: RaiseAudit },
  tx: Transaction,
): Promise<NewFraudFlag[]> {
  const created: NewFraudFlag[] = [];
  for (const flag of flags) {
    if (await recordFraudFlag(scope, flag, tx)) {
      created.push(flag);
      await audit(tx, { actor: scope, ...opts.audit(flag) });
    }
  }
  return created;
}

/**
 * C-101 (S1): after the job's transaction committed, one `fraud.flag` ops alert per flag among `keys` whose alert
 * hasn't gone out yet (ids, rule and severity only; a high-severity flag is never held back by the daily ceiling),
 * then `alerted_at` is stamped. A batched alert (inside the kind's 5-minute window) counts as raised: the window's
 * follow-up reports it. A failed delivery leaves the stamp empty and fails the job, so its retry raises it once
 * (the flags and counters don't move again). Returns how many alerts were raised.
 */
export async function alertFlags(
  scope: SystemScope,
  keys: readonly FlagKey[],
  deps: FraudJobDeps = {},
): Promise<number> {
  const pending = await unalertedFlags(scope, keys);
  if (pending.length === 0) return 0;
  const alerter = deps.alerter ?? sharedAlerter();
  let failed = 0;
  for (const flag of pending) {
    const result = await alerter.raise({
      kind: "fraud.flag",
      category: "ops",
      detail: { flagId: flag.id, rule: flag.rule, severity: flag.severity },
      urgent: flag.severity === "high",
    });
    if (result === "failed") {
      failed++;
      continue;
    }
    await markFlagAlerted(scope, flag.id);
  }
  if (failed > 0) {
    log().warn({ failed }, "fraud.flag alert not delivered: the job retries");
    throw new Error(`fraud.flag alert not delivered for ${String(failed)} flag(s)`);
  }
  return pending.length;
}
