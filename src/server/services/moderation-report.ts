import "server-only";
import { newId } from "@/lib/id";
import type { ReportInput } from "@/lib/moderation/input";
import { REPORT_ACKNOWLEDGEMENT } from "@/lib/moderation/notices";
import type { ReportKind } from "@/lib/moderation/policy";
import type { CustomerScope, ShopScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { NOTIFICATION_TYPES } from "@/server/notifications/types";
import { transaction } from "@/server/repos/_base";
import { readSellerByCode } from "@/server/repos/listing-reads";
import { callReport, insertReportReceived } from "@/server/repos/moderation";
import { UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import { isTurnstileOutage, verifyTurnstile } from "@/server/security/turnstile";
import { takeReportPlace } from "./moderation-limits";
import { MODERATION_MESSAGES } from "./moderation-messages";

/**
 * P4-04 reports (plan §5, D6, D7, D10), on their own so the report sheet's action reaches nothing that decides: the
 * Feedback pages offer it, and COMPLIANCE §1's guard keeps every offer, claim and ledger service out of their reach
 * (`src/features/feedback/guard.test.ts`). The decisions, appeals and their side effects are `moderation.ts`.
 */

const turnstileRefusal = (): AppError =>
  new AppError("VALIDATION", MODERATION_MESSAGES.checkFailed, {
    turnstileToken: [MODERATION_MESSAGES.checkFailed],
  });

export type ReportDeps = {
  /** `clientIp()` of the request. */
  ip: string;
  now?: Date;
  verify?: typeof verifyTurnstile;
};

/** What the sheet shows: the acknowledgement, for a new report and a repeat alike (§5). */
export type ReportAnswer = { acknowledged: string; repeat: boolean };

/**
 * A report (§5, D6, D7, D10): a customer reports a listing, a seller or an offer; a shop's team reports feedback
 * their shop received. A new report and its `report_received` inbox row are one transaction; a repeat (this reporter
 * already reported the open item) answers the same and gives its place back.
 */
export async function reportContent(
  scope: CustomerScope | ShopScope,
  input: ReportInput,
  deps: ReportDeps,
): Promise<ReportAnswer> {
  const isTeam = scope.kind === "shop";
  if ((input.kind === "feedback") !== isTeam) throw new AppError("FORBIDDEN");
  if (scope.kind === "shop" && input.kind === "feedback" && input.shopId !== scope.shopId)
    throw new AppError("FORBIDDEN");

  const human = await (deps.verify ?? verifyTurnstile)(input.turnstileToken, deps.ip, {
    action: "report",
  });
  if (!human.ok) {
    if (human.reason === "not-configured" || isTurnstileOutage(human.reason)) {
      log().warn({ reason: human.reason }, "report refused: security check unavailable");
      throw new AppError("UNAVAILABLE", MODERATION_MESSAGES.checkDown, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
    }
    throw turnstileRefusal();
  }

  const place = await takeReportPlace(scope.userId, deps.now);
  let answer: ReportAnswer;
  try {
    const targetId = await reportTarget(scope, input);
    const reportId = newId();
    const result = await transaction(scope, async (tx) => {
      const r = await callReport(scope, tx, {
        kind: input.kind,
        targetId,
        reason: input.reason,
        details: input.details,
        reportId,
        itemId: newId(),
      });
      if (r.outcome === "ok")
        await insertReportReceived(scope, tx, {
          id: newId(),
          payload: NOTIFICATION_TYPES.report_received.payload.parse({
            reportId,
            kind: input.kind,
          }),
          createdAt: new Date(),
        });
      return r.outcome;
    });
    answer = reportAnswer(result, input.kind);
  } catch (err) {
    await place.giveBack();
    throw err;
  }
  if (answer.repeat) await place.giveBack();
  return answer;
}

/** The definer's target id: a seller's public code becomes their id (null when this viewer can't see them). */
async function reportTarget(scope: CustomerScope | ShopScope, input: ReportInput): Promise<string> {
  if (input.kind !== "seller") return input.targetId;
  if (scope.kind !== "customer") throw new AppError("FORBIDDEN");
  const seller = await readSellerByCode(scope, input.sellerCode);
  if (!seller) throw new AppError("NOT_FOUND", MODERATION_MESSAGES.notFound);
  return seller.sellerId;
}

function reportAnswer(
  outcome: Awaited<ReturnType<typeof callReport>>["outcome"],
  kind: ReportKind,
): ReportAnswer {
  switch (outcome) {
    case "ok":
      return { acknowledged: REPORT_ACKNOWLEDGEMENT, repeat: false };
    case "repeat":
      return { acknowledged: REPORT_ACKNOWLEDGEMENT, repeat: true };
    case "own":
      throw new AppError("FORBIDDEN", MODERATION_MESSAGES.own);
    case "gone":
      throw new AppError("CONFLICT", MODERATION_MESSAGES.gone);
    case "ended":
      throw new AppError(
        "CONFLICT",
        kind === "offer" ? MODERATION_MESSAGES.offerEnded : MODERATION_MESSAGES.listingEnded,
      );
    case "not_found":
      throw new AppError("NOT_FOUND", MODERATION_MESSAGES.notFound);
  }
}
