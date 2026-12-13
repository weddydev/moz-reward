import "server-only";
import { reportOutcomeOf } from "@/lib/moderation/notices";
import { REPORT_KINDS, type ReportKind } from "@/lib/moderation/policy";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { notify } from "@/server/notifications/notify";
import { transaction } from "@/server/repos/_base";
import {
  appealedListingStillDown,
  readAppealNoticeFacts,
  readNoticeFacts,
} from "@/server/repos/moderation";

/**
 * `notifications:moderation-notice` (P4-04 plan §6, D7): a decision's notices, written by the moderator's request in
 * the decision's transaction (ids only) and sent here as the system, since an admin never writes a customer's notice.
 * The reporters hear the outcome (`report_decided`), the seller the action and the appeal link (`moderation_notice`)
 * or the appeal's answer (`appeal_decided`). In-app plus push when the recipient allows it (transactional class);
 * never email (plan v5). Each notice's id comes from (action, recipient), so a retried job writes nothing twice. An
 * erased reporter or seller has no id left on the record, so gets nothing. The job checks that its producer is the
 * moderator who acted.
 */
const JOB_SCOPE = systemScope("worker: moderation notices (one decision, from its rows)");

const SELLER_ACTIONS = ["remove", "warn", "suspend"] as const;
type SellerAction = (typeof SELLER_ACTIONS)[number];
const isSellerAction = (a: string): a is SellerAction =>
  (SELLER_ACTIONS as readonly string[]).includes(a);
const isReportKind = (k: string): k is ReportKind =>
  (REPORT_KINDS as readonly string[]).includes(k);

function assertModerator(scope: TenantScope): void {
  if (scope.kind !== "admin" || (scope.role !== "owner" && scope.role !== "moderator")) {
    throw new Error(
      "notifications:moderation-notice: the job's scope is not an admin owner or moderator",
    );
  }
}

export type ModerationNoticePayload = {
  actionId: string;
  /** An appeal's decision: the appeal it answers, and whether the listing went live again. */
  appeal?: { appealId: string; restored: boolean } | undefined;
};

export async function sendModerationNotices(
  scope: TenantScope,
  payload: ModerationNoticePayload,
): Promise<{ notified: number }> {
  assertModerator(scope);
  const facts = await readNoticeFacts(JOB_SCOPE, payload.actionId);
  if (!facts) return { notified: 0 };
  if (facts.actorId !== scope.userId)
    throw new Error("notifications:moderation-notice: not the moderator who acted");
  const at = facts.createdAt;

  if (facts.action === "appeal_grant" || facts.action === "appeal_deny") {
    if (!payload.appeal)
      throw new Error("notifications:moderation-notice: an appeal decision names its appeal");
    const appeal = await readAppealNoticeFacts(JOB_SCOPE, payload.appeal.appealId);
    if (appeal?.itemId !== facts.itemId || appeal.status === "open")
      throw new Error("notifications:moderation-notice: the appeal doesn't match the decision");
    const sellerId = appeal.sellerId;
    if (!sellerId) return { notified: 0 };
    const granted = facts.action === "appeal_grant";
    const restored = granted && payload.appeal.restored;
    // P4-10 (FOLLOWUPS L336): a granted removal whose listing is still down and not expired was held by the
    // 3-live-listings limit (moderation_appeal_decide C1); nothing else brings a removed listing back, so it holds.
    const atLimit =
      granted && !restored && (await appealedListingStillDown(JOB_SCOPE, appeal.appealedActionId));
    return transaction(JOB_SCOPE, async (tx) => {
      const ids = await notify(JOB_SCOPE, tx, [sellerId], {
        type: "appeal_decided",
        payload: {
          appealId: appeal.appealId,
          actionId: appeal.appealedActionId,
          granted,
          restored,
          ...(atLimit ? { atLimit: true as const } : {}),
        },
        dedupe: { key: `moderation:${payload.actionId}`, createdAt: at },
      });
      return { notified: ids.length };
    });
  }
  if (payload.appeal) throw new Error("notifications:moderation-notice: not an appeal decision");

  const kind = facts.itemKind;
  return transaction(JOB_SCOPE, async (tx) => {
    let notified = 0;
    if (isReportKind(kind)) {
      for (const r of facts.reporters) {
        const ids = await notify(JOB_SCOPE, tx, [r.userId], {
          type: "report_decided",
          payload: { reportId: r.reportId, kind, outcome: reportOutcomeOf(facts.action) },
          ...(r.shopId ? { shopId: r.shopId } : {}),
          dedupe: { key: `moderation:${payload.actionId}:${r.reportId}`, createdAt: at },
        });
        notified += ids.length;
      }
    }
    if (
      (kind === "listing" || kind === "seller") &&
      isSellerAction(facts.action) &&
      facts.subjectUserId
    ) {
      const ids = await notify(JOB_SCOPE, tx, [facts.subjectUserId], {
        type: "moderation_notice",
        payload: {
          actionId: payload.actionId,
          action: facts.action,
          kind,
          suspended: facts.suspends,
        },
        dedupe: { key: `moderation:${payload.actionId}`, createdAt: at },
      });
      notified += ids.length;
    }
    return { notified };
  });
}
