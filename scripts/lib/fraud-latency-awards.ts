import "server-only";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { dbProcess } from "@/server/db/process";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { type ApproveResult, approveRequest, rejectRequest } from "@/server/services/approvals";
import { requestPoints } from "@/server/services/point-requests";
import { LATENCY_PROBE_ITEM, probePlan } from "./fraud-latency";

/** £3.50: well inside a staff member's per-award limit (the demo's 200 gold) and the platform cap. */
export const PROBE_AMOUNT_PENCE = 350;

export type ProbeAward = { receiptId: string; customerId: string };

export type ProbeOutcome = { made: ProbeAward[]; skipped: { customerId: string; why: string }[] };

const PROBE_ENVS: ReadonlySet<string> = new Set(["staging", "test"]);

/**
 * The probe mints staff, owner and customer scopes, so it guards itself as well as its CLI does (P4-08 delta security
 * review L1, as `fanoutOwnerScope` in load-fanout.ts): staging and test only, never from the web process.
 */
function assertProbeAllowed(): void {
  const appEnv = env().APP_ENV;
  if (!PROBE_ENVS.has(appEnv))
    throw new Error(
      `fraud:latency probe awards are for staging and tests only (APP_ENV=${appEnv})`,
    );
  if (dbProcess() === "web")
    throw new Error("fraud:latency probe awards run from the CLI, not the web process");
}

/** The note on a probe request the probe couldn't approve (the shop's queue then shows why it was declined). */
const DECLINE_NOTE = "fraud:latency probe: not approved, declined by the probe";

/**
 * Declines a probe request the probe couldn't approve, through the normal reject service as the shop's owner (who may
 * reject a pending request and one sent to the owner alike), so nothing is left open in the demo team's queue
 * (P4-08 delta security review L4).
 */
async function declineProbeRequest(
  opts: { shopId: string; ownerId: string },
  requestId: string,
): Promise<void> {
  const owner = mintShopScope({ userId: opts.ownerId, shopId: opts.shopId, role: "owner" });
  await transaction(owner, (tx) =>
    rejectRequest(owner, { requestId, reason: "other", note: DECLINE_NOTE }, tx),
  );
}

/**
 * `pnpm fraud:latency --make-awards N` (DECISIONS 2026-12-11 "P4-08 step I — fraud:latency makes its own staging
 * awards"): N real awards through the normal service path, the same code a visit takes: each customer asks for points
 * (`requestPoints`, under their own scope: the daily cap, the shop's status and the programme all apply), then the
 * team member approves it (`approveRequest`, under their shop scope: the per-award limit, the outbox's
 * `fraud:award-check` row, RLS). Every receipt carries `LATENCY_PROBE_ITEM`.
 *
 * The caller guards first (`assertMakeAwardsAllowed`: staging/test, the demo shop) and so does this function
 * (staging/test, not the web process). A customer who already has a request waiting is left alone (the demo's own
 * open request is never approved by the probe), and a customer the service refuses (left, cap reached, erased) is
 * skipped with the reason; the caller decides whether fewer is enough. An approval that doesn't approve (sent to the
 * owner, or refused) declines the probe's own request as the shop's owner (`ownerId`) before it throws.
 */
export async function makeProbeAwards(opts: {
  shopId: string;
  approverId: string;
  ownerId: string;
  customerIds: readonly string[];
  n: number;
}): Promise<ProbeOutcome> {
  assertProbeAllowed();
  const approver = mintShopScope({ userId: opts.approverId, shopId: opts.shopId, role: "staff" });
  const out: ProbeOutcome = { made: [], skipped: [] };
  const done = new Set<string>();
  for (const customerId of probePlan(opts.n, opts.customerIds)) {
    if (done.has(customerId)) continue;
    const customer = mintCustomerScope({ userId: customerId });
    let request: Awaited<ReturnType<typeof requestPoints>>;
    try {
      request = await transaction(customer, (tx) =>
        requestPoints(customer, { shopId: opts.shopId, idempotencyKey: newId() }, tx),
      );
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      done.add(customerId);
      out.skipped.push({ customerId, why: err.code });
      continue;
    }
    if (request.outcome !== "created") {
      done.add(customerId);
      out.skipped.push({ customerId, why: `request ${request.outcome}` });
      continue;
    }
    const { requestId } = request;
    let result: ApproveResult;
    try {
      result = await transaction(approver, (tx) =>
        approveRequest(
          approver,
          { requestId, amountPence: PROBE_AMOUNT_PENCE, items: [LATENCY_PROBE_ITEM] },
          tx,
        ),
      );
    } catch (err) {
      // The approval's own error is the one to report; a request it already closed can't be declined.
      await declineProbeRequest(opts, requestId).catch((declineErr: unknown) => {
        console.warn("fraud:latency: could not decline probe request %s", requestId, declineErr);
      });
      throw err;
    }
    if (result.outcome !== "approved") {
      // The "went to" error is the one to report; a decline that fails is only warned about (P4-09 L4).
      await declineProbeRequest(opts, requestId).catch((declineErr: unknown) => {
        console.warn("fraud:latency: could not decline probe request %s", requestId, declineErr);
      });
      throw new Error(
        `fraud:latency: the probe award went to ${result.outcome} (its request was declined)`,
      );
    }
    out.made.push({ receiptId: result.receiptId, customerId });
  }
  return out;
}
