import "server-only";
import { newId } from "@/lib/id";
import { planAllows } from "@/lib/plan-state";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { writeOutbox } from "@/server/jobs/outbox";
import { MAX_TARGETS, publishRealtime } from "@/server/realtime/publish";
import { insertMarketingNotifications } from "@/server/repos/marketing";
import { shopPlanGate } from "@/server/repos/plan-states";
import { effectiveStatusOf } from "@/server/services/plan-guard";
import { type MarketingType, NOTIFICATION_TYPES, type NotificationPayload } from "./types";

/**
 * The marketing consent gate (P3-06; COMPLIANCE §3, PRODUCT §9): the one way a marketing notice is written. In-app
 * only, from jobs only (a shop could otherwise probe one person's consent), and never by email. P3-07: the global
 * category (MUST 9) is part of the insert's consent predicate. Push (P3-07 step B): one `notifications:push-system` job
 * per call, which re-checks consent and holds quiet hours and the cross-shop cap when it runs (push-dispatch.ts).
 */
export async function marketingAllowed(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
  now: Date,
): Promise<boolean> {
  const gate = await shopPlanGate(scope, tx, shopId);
  return gate !== null && planAllows("push-marketing", effectiveStatusOf(gate, now));
}

function unclassed(type: string): never {
  throw new Error(`notifyMarketing: "${type}" has no marketing category (class table)`);
}

/**
 * Notifies those of `userIds` (≤ 100) who are current, opted-in, unmuted members of the shop, if its plan allows
 * marketing. Returns how many got it. The caller makes it once-only (its own row in the same transaction).
 */
export async function notifyMarketing<T extends MarketingType>(
  scope: SystemScope,
  tx: Transaction,
  userIds: readonly string[],
  input: { type: T; shopId: string; payload: NotificationPayload<T>; adultsOnly: boolean },
  now: Date,
): Promise<number> {
  if (userIds.length === 0) return 0;
  if (userIds.length > MAX_TARGETS)
    throw new Error(`notifyMarketing: at most ${String(MAX_TARGETS)} recipients per call`);
  const payload = NOTIFICATION_TYPES[input.type].payload.parse(input.payload);
  if (!(await marketingAllowed(scope, tx, input.shopId, now))) return 0;
  // The real clock, not `now`: the row's partition and the push job's key (`now` may be a test's clock).
  const createdAt = new Date();
  const sent = await insertMarketingNotifications(
    scope,
    tx,
    [...new Set(userIds)].map((userId) => ({ id: newId(), userId })),
    {
      createdAt,
      shopId: input.shopId,
      type: input.type,
      // Every marketing type names its category (class table); the guard keeps the type checker honest.
      category: NOTIFICATION_TYPES[input.type].marketingCategory ?? unclassed(input.type),
      payload,
      adultsOnly: input.adultsOnly,
    },
  );
  if (sent.length === 0) return 0;
  const only = sent.length === 1 ? sent[0] : undefined;
  await publishRealtime(
    scope,
    tx,
    sent.map((r) => ({ kind: "user" as const, id: r.userId })),
    { type: "notification", data: only ? { notificationId: only.id } : {} },
  );
  await writeOutbox(scope, tx, "notifications", "push-system", {
    notificationIds: sent.map((r) => r.id),
    createdAt: createdAt.toISOString(),
  });
  return sent.length;
}
