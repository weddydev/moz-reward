import "server-only";
import { newId } from "@/lib/id";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import type { PushSubscriptionInput } from "@/server/notifications/push-endpoint";
import { transaction } from "@/server/repos/_base";
import {
  deleteOwnPushSubscription,
  insertOwnPushSubscription,
  lockOwnPushSubscriptions,
  moveOwnPushSubscription,
  pruneOwnPushSubscriptions,
  rebindOwnPushSubscription,
} from "@/server/repos/push-subscriptions";

/**
 * Subscribing a browser to Web Push (P3-07; security design MUSTs 6–8). The client calls it when the customer turns
 * push on and again on each signed-in load (re-bind): the subscription follows the session it was last bound to, so
 * signing out, revoking that session or its expiry stops pushes to the device (MUST 7). Everything runs in one
 * transaction under a per-user advisory lock: move or insert, then keep the newest 10 (MUST 8).
 */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

const UNIQUE_VIOLATION = "23505";

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = e.cause?.code ?? e.code;
  return typeof code === "string" ? code : undefined;
}

export type SubscribeResult = { subscriptionId: string; moved: boolean; dropped: number };

export async function subscribeToPush(
  scope: CustomerScope,
  sessionId: string | null,
  input: PushSubscriptionInput,
): Promise<SubscribeResult> {
  // Every signed-in request carries its session id; without one there is nothing to tie the device to (MUST 7).
  if (!sessionId) throw new AppError("NOT_FOUND", "Sign in again to turn on notifications.");
  try {
    return await transaction(scope, async (tx) => {
      await lockOwnPushSubscriptions(scope, tx);
      const id = newId();
      const args = { id, endpoint: input.endpoint, keys: input.keys, sessionId };
      const found = await moveOwnPushSubscription(scope, tx, args);
      let subscriptionId: string;
      let moved = false;
      if (found === null) {
        await insertOwnPushSubscription(scope, tx, args);
        subscriptionId = id;
      } else if (found === id) {
        subscriptionId = id; // the same browser, re-subscribing under this account (MUST 6)
        moved = true;
      } else {
        await rebindOwnPushSubscription(scope, tx, {
          id: found,
          keys: input.keys,
          sessionId,
        });
        subscriptionId = found;
      }
      const dropped = await pruneOwnPushSubscriptions(scope, tx, MAX_PUSH_SUBSCRIPTIONS);
      return { subscriptionId, moved, dropped };
    });
  } catch (err) {
    // Another browser's keys for a stored endpoint, or another account saving the same endpoint at once.
    if (pgCode(err) === UNIQUE_VIOLATION)
      throw new AppError("CONFLICT", "This device's notifications are set up on another account.");
    throw err;
  }
}

/** Turns push off for this device: deletes the caller's subscription with this endpoint (no-op when not theirs). */
export async function unsubscribeFromPush(
  scope: CustomerScope,
  endpoint: string,
): Promise<{ removed: boolean }> {
  return { removed: await deleteOwnPushSubscription(scope, endpoint) };
}
