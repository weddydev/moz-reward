import "server-only";
import { alertsShop, feedbackAlertKey } from "@/lib/low-rating";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { notify } from "@/server/notifications/notify";
import { publishRealtime } from "@/server/realtime/publish";
import { transaction } from "@/server/repos/_base";
import { readFeedbackForAlert } from "@/server/repos/feedback";
import { activeTeamIds } from "@/server/repos/point-requests";

const ALERT_SCOPE = systemScope("worker: tells a shop's team about a low private rating");

/**
 * `notifications:feedback-received` (P3-03): queued for every rating, by the customer who wrote it. A low one alerts
 * the shop's active team, each person once, up to the shop's daily cap (`alertsShop`, P3-14). `shops.notify_feedback`
 * is about push (P3-07), so it isn't read here.
 */
export async function alertLowRating(
  scope: TenantScope,
  feedbackId: string,
): Promise<{ alerted: number }> {
  if (scope.kind !== "customer") throw new Error("feedback-received: not a customer's feedback");
  return transaction(ALERT_SCOPE, async (tx) => {
    const row = await readFeedbackForAlert(ALERT_SCOPE, { feedbackId, authorId: scope.userId }, tx);
    if (!row || !alertsShop(row)) return { alerted: 0 };
    const { shopId, createdAt } = row;
    const team = await activeTeamIds(ALERT_SCOPE, tx, shopId);
    await notify(ALERT_SCOPE, tx, team, {
      type: "feedback_alert",
      shopId,
      payload: { shopId, feedbackId },
      dedupe: { key: feedbackAlertKey(feedbackId), createdAt },
    });
    // Open dashboards listen to the shop's channel, not to each person's.
    await publishRealtime(ALERT_SCOPE, tx, [{ kind: "shop", id: shopId }], {
      type: "notification",
      data: {},
    });
    return { alerted: team.length };
  });
}
