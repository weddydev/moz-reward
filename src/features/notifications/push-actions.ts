"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { privilegedKind } from "@/server/auth/privileged";
import { forgetPush, pushRemembered, rememberPush } from "@/server/auth/push-cookie";
import { type Principal, requireOwnAccount } from "@/server/authz";
import { AppError } from "@/server/errors";
import {
  PUSH_ENDPOINT_MAX,
  pushSubscribeInput,
  pushSubscriptionInput,
} from "@/server/notifications/push-endpoint";
import {
  rebindPushToSession,
  restorePushToSession,
  subscribeToPush,
  unsubscribeFromPush,
  unsubscribeSessionFromPush,
} from "@/server/services/push-subscriptions";

/**
 * Web Push subscriptions (P3-07; security design MUSTs 2, 6–8). Server actions, so Next's own Origin check applies (a
 * cross-site form or fetch can't call them) on top of the session. Any signed-in user may subscribe their own device
 * (customers, and shop teams for their transactional pushes once their second step is done: `requirePushAccount`); the
 * user and session always come from the request, never the input. Both limits fail closed (friendly 503 + Retry-After): a stored endpoint is a POST target for the worker.
 */

/**
 * P5-14 (fu-B-p513low2 LOW 1 and 2): who may get push on: the caller's own account, and for a team account only once its
 * second step is done, so a password alone never ties a team member's pushes to its session. The role is read from the
 * database, not the principal: a suspended member and someone still enrolling have no active role there. Turning push
 * off is open to everyone signed in.
 */
async function requirePushAccount(p: Principal | null): ReturnType<typeof requireOwnAccount> {
  const own = await requireOwnAccount(p);
  if (p && !p.mfaVerified && (await privilegedKind(p.userId)) !== null)
    throw new AppError(
      "MFA_REQUIRED",
      "This account needs its two-step sign-in before notifications can be turned on.",
    );
  return own;
}

/**
 * Turn push on for this browser (a press), or re-bind it to the current session on a signed-in load (`rebind: true`:
 * only the caller's own row; `subscribed: false` when there is none, so the client turns the browser's copy off).
 */
export const subscribePush = defineAction({
  name: "push.subscribe",
  input: pushSubscribeInput,
  authorize: (_input, p) => requirePushAccount(p),
  rateLimit: { max: 20, windowSec: 600, failMode: "closed" },
  handler: async (input, { scope, sessionId }) => {
    if (input.rebind) {
      const r = await rebindPushToSession(scope, sessionId, input);
      if (r.bound && sessionId) await rememberPush(sessionId);
      else await forgetPush();
      return { subscribed: r.bound, dropped: 0 };
    }
    const r = await subscribeToPush(scope, sessionId, {
      endpoint: input.endpoint,
      keys: input.keys,
    });
    if (sessionId) await rememberPush(sessionId);
    return { subscribed: true, dropped: r.dropped };
  },
});

/**
 * P5-02: whether this browser may get its subscription back without a press (its storage was cleared): only when push
 * was turned on here in this very session (`push-cookie.ts`). Asked before the browser subscribes, so nobody else's
 * phone ever does.
 */
export const pushRestorable = defineAction({
  name: "push.restorable",
  input: z.object({}).strict(),
  authorize: (_input, p) => requirePushAccount(p),
  rateLimit: { max: 20, windowSec: 600, failMode: "closed" },
  handler: async (_input, { sessionId }) => ({ restorable: await pushRemembered(sessionId) }),
});

/** P5-02: stores the re-created subscription in place of this session's old one; never takes another account's. */
export const restorePush = defineAction({
  name: "push.restore",
  input: pushSubscriptionInput,
  authorize: (_input, p) => requirePushAccount(p),
  rateLimit: { max: 20, windowSec: 600, failMode: "closed" },
  handler: async (input, { scope, sessionId }) => {
    if (!sessionId || !(await pushRemembered(sessionId)))
      throw new AppError("FORBIDDEN", "Turn on notifications again on this device.");
    await restorePushToSession(scope, sessionId, input);
    return { restored: true };
  },
});

/**
 * Turn push off for this browser (also sent by the service worker's "signed out" message, MUST 7). Without an endpoint
 * (the browser has lost its subscription) this session's own go, and either way it is not restored later.
 */
export const unsubscribePush = defineAction({
  name: "push.unsubscribe",
  input: z.object({ endpoint: z.string().min(1).max(PUSH_ENDPOINT_MAX).optional() }).strict(),
  authorize: (_input, p) => requireOwnAccount(p),
  rateLimit: { max: 20, windowSec: 600, failMode: "closed" },
  handler: async ({ endpoint }, { scope, sessionId }) => {
    await forgetPush();
    if (endpoint !== undefined) return unsubscribeFromPush(scope, endpoint);
    return sessionId ? unsubscribeSessionFromPush(scope, sessionId) : { removed: false };
  },
});
