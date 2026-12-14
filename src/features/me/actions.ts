"use server";

import { cookies } from "next/headers";
import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireAccountDeletion, requireCustomer } from "@/server/authz";
import { startOwnDeletion } from "@/server/services/account-deletion";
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

/** Better Auth's own cookies (session token, cached session data, "don't remember"), with or without `__Secure-`. */
const AUTH_COOKIE = /^(?:__Secure-)?[a-z0-9_-]+\.(?:session_token|session_data|dont_remember)$/i;

/**
 * P5-01 (plan §2): the customer deletes their own account from the confirm page. Nothing comes from the client but
 * the "I understand" tick: the account is the session's, the session's start comes from the policy (the service
 * wants a sign-in in the last 15 minutes). 5 an hour, refusals included, refused when the limiter is down. On
 * success every session is already gone (the definer); this response also expires the auth cookies, and the page
 * clears the device's stored card and caches as sign-out does (step D).
 */
export const deleteMyAccountAction = defineAction({
  name: "me.account.delete",
  input: z.object({ understood: z.literal(true) }).strict(),
  authorize: (_input, p) => requireAccountDeletion(p),
  rateLimit: { max: 5, windowSec: 3600, failMode: "closed" },
  handler: async (_input, ctx, { ip }) => {
    const started = await startOwnDeletion(ctx.scope, {
      sessionCreatedAt: ctx.sessionCreatedAt,
      ip,
    });
    const jar = await cookies();
    for (const c of jar.getAll()) {
      if (!AUTH_COOKIE.test(c.name)) continue;
      jar.set(c.name, "", {
        maxAge: 0,
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: c.name.startsWith("__Secure-"),
      });
    }
    return { status: started.status };
  },
});
