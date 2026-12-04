"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import { cancelOwnAccountRecovery } from "@/server/services/account-recovery";

/**
 * Me's actions (P2-13 plan §4 [8]). The customer stops a move of their own login email during its 72-hour hold:
 * the account is always the session's (the definer matches `app.user_id`), the request the one named. The service
 * audits the cancel (`customer.recovery_cancel`, source `customer`) in the definer's transaction.
 */
export const cancelMyRecoveryAction = defineAction({
  name: "me.recovery.cancel",
  input: z.object({ recoveryId: z.uuid().transform((id) => id.toLowerCase()) }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  // A safety action: a few presses a minute is plenty; refused (not waved through) when the limiter is down.
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  // Me is rendered per request; the notice refreshes it after the answer (router.refresh).
  handler: (input, scope, { ip }) =>
    cancelOwnAccountRecovery(scope, { recoveryId: input.recoveryId, ip }),
});
