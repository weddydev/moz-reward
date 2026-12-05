"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireOwnAccount } from "@/server/authz";
import { PUSH_ENDPOINT_MAX, pushSubscriptionInput } from "@/server/notifications/push-endpoint";
import { subscribeToPush, unsubscribeFromPush } from "@/server/services/push-subscriptions";

/**
 * Web Push subscriptions (P3-07; security design MUSTs 2, 6–8). Server actions, so Next's own Origin check applies (a
 * cross-site form or fetch can't call them) on top of the session. Any signed-in user may subscribe their own device
 * (customers, and shop teams for their transactional pushes); the user and session always come from the request, never
 * the input. Both limits fail closed (friendly 503 + Retry-After): a stored endpoint is a POST target for the worker.
 */

/** Turn push on for this browser, or re-bind it to the current session on a signed-in load. */
export const subscribePush = defineAction({
  name: "push.subscribe",
  input: pushSubscriptionInput,
  authorize: (_input, p) => requireOwnAccount(p),
  rateLimit: { max: 20, windowSec: 600, failMode: "closed" },
  handler: async (input, { scope, sessionId }) => {
    const r = await subscribeToPush(scope, sessionId, input);
    return { subscribed: true as const, dropped: r.dropped };
  },
});

/** Turn push off for this browser (also sent by the service worker's "signed out" message, MUST 7). */
export const unsubscribePush = defineAction({
  name: "push.unsubscribe",
  input: z.object({ endpoint: z.string().min(1).max(PUSH_ENDPOINT_MAX) }).strict(),
  authorize: (_input, p) => requireOwnAccount(p),
  rateLimit: { max: 20, windowSec: 600, failMode: "closed" },
  handler: ({ endpoint }, { scope }) => unsubscribeFromPush(scope, endpoint),
});
