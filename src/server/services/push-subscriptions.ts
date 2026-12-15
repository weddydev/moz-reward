import "server-only";
import { newId } from "@/lib/id";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import type {
  PushSubscribeInput,
  PushSubscriptionInput,
} from "@/server/notifications/push-endpoint";
import { transaction } from "@/server/repos/_base";
import {
  deleteOwnPushSubscription,
  deleteOwnPushSubscriptionsOfSession,
  findOwnPushSubscription,
  insertOwnPushSubscription,
  lockOwnPushSubscriptions,
  moveOwnPushSubscription,
  pruneOwnPushSubscriptions,
  rebindOwnPushSubscription,
} from "@/server/repos/push-subscriptions";

/**
 * Subscribing a browser to Web Push (P3-07; security design MUSTs 6–8). `subscribeToPush` runs when the customer
 * presses "Turn on" (it may move this browser's endpoint from another account, MUST 6); `rebindPushToSession` on each
 * signed-in load: the subscription follows the session it was last bound to, so signing out, revoking that session or
 * its expiry stops pushes to the device (MUST 7). A re-bind only ever touches the caller's own row: it never moves an
 * endpoint between accounts or creates one, so whoever signs in next on a browser gets no push until they press
 * (step C review #1). Everything runs in one transaction under a per-user advisory lock (MUST 8: newest 10).
 */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

const UNIQUE_VIOLATION = "23505";

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = e.cause?.code ?? e.code;
  return typeof code === "string" ? code : undefined;
}

export type SubscribeResult = { subscriptionId: string; dropped: number };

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
      if (found === null) {
        await insertOwnPushSubscription(scope, tx, args);
        subscriptionId = id;
      } else if (found === id) {
        subscriptionId = id; // the same browser, re-subscribing under this account (MUST 6)
      } else {
        await rebindOwnPushSubscription(scope, tx, {
          id: found,
          keys: input.keys,
          sessionId,
        });
        subscriptionId = found;
      }
      const dropped = await pruneOwnPushSubscriptions(scope, tx, MAX_PUSH_SUBSCRIPTIONS);
      return { subscriptionId, dropped };
    });
  } catch (err) {
    // Another browser's keys for a stored endpoint, or another account saving the same endpoint at once.
    if (pgCode(err) === UNIQUE_VIOLATION)
      throw new AppError("CONFLICT", "This device's notifications are set up on another account.");
    throw err;
  }
}

/**
 * A signed-in load's re-bind: the caller's own row for this endpoint (or for `previousEndpoint`, when the browser just
 * replaced a subscription made with an older key) is tied to this session; anything else changes nothing and answers
 * `bound: false` (the client then drops the browser's subscription, so it shows push as off).
 */
export async function rebindPushToSession(
  scope: CustomerScope,
  sessionId: string | null,
  input: PushSubscribeInput,
): Promise<{ bound: boolean }> {
  if (!sessionId) return { bound: false };
  try {
    return await transaction(scope, async (tx) => {
      await lockOwnPushSubscriptions(scope, tx);
      // The endpoint being replaced, when the browser reports an older one (the same endpoint again is a plain re-bind).
      const previous =
        input.previousEndpoint === input.endpoint ? undefined : input.previousEndpoint;
      const own = await findOwnPushSubscription(scope, tx, previous ?? input.endpoint);
      if (own === null) return { bound: false };
      if (previous !== undefined) {
        // The old row's endpoint is dead (the browser unsubscribed it): the new one takes its place, same account.
        await deleteOwnPushSubscription(scope, previous, tx);
        await insertOwnPushSubscription(scope, tx, {
          id: newId(),
          endpoint: input.endpoint,
          keys: input.keys,
          sessionId,
        });
      } else {
        await rebindOwnPushSubscription(scope, tx, { id: own, keys: input.keys, sessionId });
      }
      return { bound: true };
    });
  } catch (err) {
    if (pgCode(err) === UNIQUE_VIOLATION)
      throw new AppError("CONFLICT", "This device's notifications are set up on another account.");
    throw err;
  }
}

/**
 * P5-02: a browser that lost its subscription with its storage gets a new one, for the caller's own session that had
 * push on (the action checks that). It replaces this session's rows and is never a move: an endpoint already stored,
 * whoever's it is, is a CONFLICT and nothing changes.
 */
export async function restorePushToSession(
  scope: CustomerScope,
  sessionId: string,
  input: PushSubscriptionInput,
): Promise<void> {
  try {
    await transaction(scope, async (tx) => {
      await lockOwnPushSubscriptions(scope, tx);
      await deleteOwnPushSubscriptionsOfSession(scope, sessionId, tx);
      await insertOwnPushSubscription(scope, tx, {
        id: newId(),
        endpoint: input.endpoint,
        keys: input.keys,
        sessionId,
      });
      await pruneOwnPushSubscriptions(scope, tx, MAX_PUSH_SUBSCRIPTIONS);
    });
  } catch (err) {
    if (pgCode(err) === UNIQUE_VIOLATION)
      throw new AppError("CONFLICT", "This device's notifications are set up on another account.");
    throw err;
  }
}

/** Turns push off for this session when the browser no longer knows its endpoint (P5-02). */
export async function unsubscribeSessionFromPush(
  scope: CustomerScope,
  sessionId: string,
): Promise<{ removed: boolean }> {
  return { removed: (await deleteOwnPushSubscriptionsOfSession(scope, sessionId)) > 0 };
}

/** Turns push off for this device: deletes the caller's subscription with this endpoint (no-op when not theirs). */
export async function unsubscribeFromPush(
  scope: CustomerScope,
  endpoint: string,
): Promise<{ removed: boolean }> {
  return { removed: await deleteOwnPushSubscription(scope, endpoint) };
}
