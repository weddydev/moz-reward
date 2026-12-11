import "server-only";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { approveRequest } from "@/server/services/approvals";
import { requestPoints } from "@/server/services/point-requests";
import { LATENCY_PROBE_ITEM, probePlan } from "./fraud-latency";

/** £3.50: well inside a staff member's per-award limit (the demo's 200 gold) and the platform cap. */
export const PROBE_AMOUNT_PENCE = 350;

export type ProbeAward = { receiptId: string; customerId: string };

export type ProbeOutcome = { made: ProbeAward[]; skipped: { customerId: string; why: string }[] };

/**
 * `pnpm fraud:latency --make-awards N` (DECISIONS 2026-12-11 "P4-08 step I — fraud:latency makes its own staging
 * awards"): N real awards through the normal service path, the same code a visit takes: each customer asks for points
 * (`requestPoints`, under their own scope: the daily cap, the shop's status and the programme all apply), then the
 * team member approves it (`approveRequest`, under their shop scope: the per-award limit, the outbox's
 * `fraud:award-check` row, RLS). Every receipt carries `LATENCY_PROBE_ITEM`.
 *
 * The caller guards first (`assertMakeAwardsAllowed`: staging/test, the demo shop). A customer who already has a
 * request waiting is left alone (the demo's own open request is never approved by the probe), and a customer the
 * service refuses (left, cap reached, erased) is skipped with the reason; the caller decides whether fewer is enough.
 */
export async function makeProbeAwards(opts: {
  shopId: string;
  approverId: string;
  customerIds: readonly string[];
  n: number;
}): Promise<ProbeOutcome> {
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
    const result = await transaction(approver, (tx) =>
      approveRequest(
        approver,
        {
          requestId: request.requestId,
          amountPence: PROBE_AMOUNT_PENCE,
          items: [LATENCY_PROBE_ITEM],
        },
        tx,
      ),
    );
    if (result.outcome !== "approved")
      throw new Error(`fraud:latency: the probe award went to ${result.outcome}`);
    out.made.push({ receiptId: result.receiptId, customerId });
  }
  return out;
}
