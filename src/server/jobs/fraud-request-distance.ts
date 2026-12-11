import "server-only";
import { FRAUD_LIMITS, FRAUD_RULES } from "@/lib/fraud/rules";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readOwnRequestShop } from "@/server/repos/point-requests";
import { alertFlags, type FraudJobDeps, recordFlags } from "./fraud-flags";

const FLAG_SCOPE = systemScope("worker: record a far-from-shop fraud flag");

/**
 * `fraud:request-distance` (P4-08 rule 10, plan §2 and "Location"; human H2): a points request whose customer tapped
 * "Add my location" and was more than 3.0 km from the shop (accuracy ≤ 1 km). The request service measured it in JS
 * and queued only the request id and the distance rounded to 0.1 km; the position itself was never stored, logged or
 * queued (S4). The job checks the request is the producing customer's own, re-checks the bound and records one
 * `request_far_from_shop` flag per request (low; medium beyond 50 km). The request is untouched.
 */
export async function flagRequestDistance(
  payload: { requestId: string; distanceKm: number },
  scope: TenantScope,
  deps: FraudJobDeps = {},
): Promise<{ flagged: boolean } | { skipped: "not-visible" }> {
  const own = scope.kind === "customer" ? await readOwnRequestShop(scope, payload.requestId) : null;
  if (!own) return { skipped: "not-visible" };
  if (!(payload.distanceKm > FRAUD_LIMITS.farFromShopKm)) return { flagged: false };
  const flag = {
    rule: FRAUD_RULES.requestFarFromShop,
    entity: "request" as const,
    entityId: payload.requestId,
    details: { shopId: own.shopId, requestId: payload.requestId, distanceKm: payload.distanceKm },
  };
  const created = await transaction(FLAG_SCOPE, (tx) =>
    recordFlags(
      FLAG_SCOPE,
      [flag],
      {
        audit: (f) => ({
          action: "fraud_flag.raise_request",
          entity: "point_request",
          entityId: f.entityId,
          meta: { rule: f.rule, shopId: own.shopId },
        }),
      },
      tx,
    ),
  );
  await alertFlags(FLAG_SCOPE, [flag], deps);
  if (created.length > 0)
    log().warn(
      { requestId: payload.requestId, shopId: own.shopId },
      "fraud flag: request far from shop",
    );
  return { flagged: true };
}
