import "server-only";
import { systemScope } from "@/server/authz/scope";
import { poolFor } from "@/server/repos/_base";
import { recordHeartbeat } from "@/server/repos/jobs";
import { recordAudit } from "@/server/services/audit";
import { SYNTHETIC_HEARTBEATS } from "./health-monitor";

const SCOPE = systemScope("synthetic checks: run result");

/**
 * A synthetic check run's result (P5-12 step D; scripts/synthetic-check.ts): the heartbeat health.synthetic reads
 * (value = total ms) and one audit row, counts only (design check M4: SECURITY §3 audits each system-scope run, and
 * the run's minted session skips the sign-in audit hook). Never a cookie, token, email or page body.
 */
export async function recordSyntheticRun(r: {
  ok: boolean;
  checks: number;
  failed: number;
  ms: number;
  refused: boolean;
}): Promise<void> {
  await recordHeartbeat(SCOPE, r.ok ? SYNTHETIC_HEARTBEATS.ok : SYNTHETIC_HEARTBEATS.failed, r.ms);
  await recordAudit(poolFor(SCOPE), {
    actorId: null,
    actorRole: "system",
    action: "synthetic.check",
    entity: "synthetic_check",
    meta: { ok: r.ok, checks: r.checks, failed: r.failed, refused: r.refused, ms: r.ms },
  });
}
