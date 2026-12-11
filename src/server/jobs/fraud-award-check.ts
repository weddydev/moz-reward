import "server-only";
import { sharedDeviceSignals } from "@/server/auth/device-signal";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readAwardParties, recordFraudFlag } from "@/server/repos/fraud";
import { audit } from "@/server/services/audit";

/** The rule's name in fraud_flags (the P4-08 monitor lists flags by rule). */
export const AWARD_SAME_DEVICE = "award_same_device";

/** moz_worker's insert into fraud_flags, after the approver's own scope has read the award. */
const FLAG_SCOPE = systemScope("worker: record a fraud rule hit for an award");

/** moz_worker's count of shared device keys (the definer returns counts only, migration p4_08_fraud). */
const DEVICE_SCOPE = systemScope(
  "worker: did the award's team member and customer share a device lately",
);

type AwardParty = "approver" | "router";

export type AwardCheckResult =
  { receiptId: string; flagged: boolean } | { receiptId: string; skipped: "not-visible" };

/**
 * `fraud:award-check` (P1-12, PRODUCT §5 and §16): an award to a customer account seen on the approver's device
 * stands, but raises a flag for the fraud monitor. "Seen on the same device" = the approver (or, for an award
 * routed to the owner, the staff member who routed it) and the customer share a hashed device signal (browser
 * family + IP hash, P4-08 C-102; they survive sign-out) seen in the last 90 days (`shared_device_signals`: counts
 * only). Every shared key seen only in-shop (approval/request captures: shop Wi-Fi) makes the flag medium, not
 * high (S2; the severity trigger reads `outsideShop`). Runs under the
 * approving team member's scope, so it checks only an award that scope can still see; a deactivated approver,
 * another shop or a non-team scope ends the job without a retry. Idempotent: one flag (and one audit row) per
 * receipt however often it runs.
 */
export async function checkAwardDevice(
  ids: { receiptId: string; requestId: string },
  scope: TenantScope,
): Promise<AwardCheckResult> {
  const { receiptId } = ids;
  const parties = scope.kind === "shop" ? await readAwardParties(scope, ids) : null;
  if (!parties) {
    log().info(
      { receiptId, scope: scope.kind },
      "award check skipped: not visible to its producer",
    );
    return { receiptId, skipped: "not-visible" };
  }
  // A routed award has two team members behind it: the one who routed it (the likely colluder) and the owner.
  const checked: { party: AwardParty; userId: string }[] = [
    { party: "approver", userId: parties.approverId },
  ];
  if (parties.routerId && parties.routerId !== parties.approverId) {
    checked.push({ party: "router", userId: parties.routerId });
  }
  const hits: { party: AwardParty; matches: number; outsideShop: number }[] = [];
  for (const { party, userId } of checked) {
    const { shared, outsideShop } = await sharedDeviceSignals(
      DEVICE_SCOPE,
      userId,
      parties.customerId,
    );
    if (shared > 0) hits.push({ party, matches: shared, outsideShop });
  }
  if (hits.length === 0) return { receiptId, flagged: false };

  const details = {
    shopId: parties.shopId,
    requestId: parties.requestId,
    membershipId: parties.membershipId,
    // The device key in use: browser family + IP hash, or the fingerprint + IP hash once switched on (H1).
    signal: env().FRAUD_DEVICE_FINGERPRINT === "on" ? "fp+ip" : "browser+ip",
    party: hits.map((h) => h.party).join("+"),
    matches: hits.reduce((n, h) => n + h.matches, 0),
    outsideShop: hits.reduce((n, h) => n + h.outsideShop, 0),
  };
  const created = await transaction(FLAG_SCOPE, async (tx) => {
    const isNew = await recordFraudFlag(
      FLAG_SCOPE,
      { rule: AWARD_SAME_DEVICE, entity: "receipt", entityId: receiptId, details },
      tx,
    );
    if (isNew) {
      await audit(tx, {
        actor: FLAG_SCOPE,
        action: "fraud_flag.raise",
        entity: "receipt",
        entityId: receiptId,
        meta: { rule: AWARD_SAME_DEVICE, shopId: parties.shopId, party: details.party },
      });
    }
    return isNew;
  });
  log().warn(
    { receiptId, shopId: parties.shopId, rule: AWARD_SAME_DEVICE, party: details.party, created },
    "fraud flag: award to an account seen on a team member's device",
  );
  return { receiptId, flagged: true };
}
