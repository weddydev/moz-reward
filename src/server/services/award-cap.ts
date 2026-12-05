import "server-only";
import { type AwardCap, awardCapInput, awardCapTarget } from "@/lib/award-cap";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, validationError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { readAwardCapSetting, upsertAwardCap } from "@/server/repos/award-cap";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "./audit";

/*
 * The platform cap per award on Content settings (C-97; PRODUCT §5 "configurable by an Admin Owner"; P2-15 plan §5,
 * §7, §9; design check LOW 1). The admin owner edits it after a fresh TOTP step-up bound to the exact new values; a
 * moderator sees it read-only; every other role has no page. Walls, outermost first: the action's
 * requireAdminRole(['owner']), the check here, 10 changes an hour per owner (fails closed), RLS (0029's RESTRICTIVE
 * policies: only the owner writes the key) and the trigger (0089: a value `award_cap()` wouldn't use is refused).
 * The audit row (old and new pence and gold) is written in the same transaction, and the step-up grant is used up
 * last inside it: no grant, nothing kept.
 */

export const AWARD_CAP_LIMIT = { max: 10, windowSec: 60 * 60 } as const;

export const AWARD_CAP_SERVICE_MESSAGES = {
  stepUp: "Please confirm it's you with your authenticator app first.",
  invalid: "That cap isn't allowed. Use £1.00 to £100,000.00 and 1 to 100,000 gold.",
} as const;

export type AwardCapCard = AwardCap & { stored: boolean; editable: boolean };

const READERS = new Set(["owner", "moderator"]);

/** The card's value: the cap in force (the default when none is stored). Owner and moderator only. */
// admin-scope: global configuration with no shop rows; reading it isn't an admin.read of anyone's data
export async function readAwardCapCard(scope: AdminScope): Promise<AwardCapCard> {
  if (!READERS.has(scope.role)) throw new AppError("FORBIDDEN");
  const cap = await transaction(scope, (tx) => readAwardCapSetting(scope, tx));
  return { ...cap, editable: scope.role === "owner" };
}

/** The step-up's purpose and target for one cap change (shared with the step-up action, so they always agree). */
export const awardCapStepUp = (cap: AwardCap): { purpose: "award-cap"; capTarget: string } => ({
  purpose: "award-cap",
  capTarget: awardCapTarget(cap),
});

/**
 * Saves a new cap. Out of bounds → VALIDATION with the field's message, nothing saved; no step-up grant for these
 * exact values → MFA_REQUIRED, nothing saved.
 */
// admin-scope: an audited change of one global setting, owner only, behind a step-up bound to the new values
export async function setAwardCap(
  scope: AdminScope,
  input: { pence: number; gold: number; sessionId: string | undefined; ip: string },
): Promise<{ from: AwardCap; to: AwardCap }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const parsed = awardCapInput.safeParse({ pence: input.pence, gold: input.gold });
  if (!parsed.success) throw validationError(parsed.error);
  const to = parsed.data;
  if (!input.sessionId) throw new AppError("REAUTH_REQUIRED");
  const sessionId = input.sessionId;
  await limitOrThrow({ key: `award-cap:${scope.userId}`, ...AWARD_CAP_LIMIT, onError: "closed" });
  try {
    return await transaction(scope, async (tx) => {
      const from = await upsertAwardCap(scope, to, tx);
      await audit(tx, {
        actor: scope,
        action: "content.award_cap_update",
        entity: "content_setting",
        entityId: "award_cap",
        meta: { fromPence: from.pence, fromGold: from.gold, toPence: to.pence, toGold: to.gold },
        ip: input.ip,
      });
      const granted = await consumeStepUp({
        sessionId,
        userId: scope.userId,
        ...awardCapStepUp(to),
      });
      if (!granted) throw new AppError("MFA_REQUIRED", AWARD_CAP_SERVICE_MESSAGES.stepUp);
      return { from, to };
    });
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.CHECK_VIOLATION && constraint === "content_settings_award_cap_valid") {
      throw new AppError("VALIDATION", AWARD_CAP_SERVICE_MESSAGES.invalid);
    }
    throw err;
  }
}
