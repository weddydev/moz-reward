"use server";

import { z } from "zod";
import { FLAG_STOP } from "@/lib/flag-switches";
import { REVIEW_ACCESS_WHY } from "@/lib/review-access";
import { defineAction } from "@/server/actionTemplate";
import { reviewAccessBlock } from "@/server/auth/review-access";
import { reviewSwitchSet } from "@/server/auth/review-switch";
import { requireAdminRole } from "@/server/authz";
import { AppError } from "@/server/errors";
import { requestLogger } from "@/server/log";
import { FLAG_KEYS, type FlagChange, setFlag } from "@/server/services/flags";

/**
 * Super admin → Content settings: set a feature flag to the value asked for (never "the other one", so a repeated send
 * changes nothing). `base` is the version the page showed (null: nothing stored yet): starting something again
 * needs it, and is refused from an old page; a stop needs none and never is (`setFlag`). The reference action for the template
 * (P0-07): every step is used — session, strict schema, admin-owner policy, rate limit, transaction,
 * audit row in the same transaction, an after-commit side effect, typed Result.
 */
export const setFeatureFlag = defineAction({
  name: "flags.set",
  input: z
    .object({
      key: z.enum(FLAG_KEYS),
      enabled: z.boolean(),
      base: z.string().max(40).nullable().optional(),
    })
    .strict()
    .refine(({ key, enabled, base }) => enabled === FLAG_STOP[key] || base !== undefined, {
      path: ["base"],
      error: "Reload the page, then try again.",
    }),
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  // Open: flags are kill switches, and an admin must be able to flip one during a Redis outage.
  rateLimit: { max: 30, windowSec: 60, failMode: "open" },
  audit: ({ key }, _scope, { from, enabled }: FlagChange) => ({
    action: "feature_flag.set",
    entity: "feature_flag",
    entityId: key,
    meta: { from, to: enabled },
  }),
  handler: async ({ key, enabled, base }, scope, { tx, afterCommit, requestId }) => {
    // W7: a switch stored on where nobody can sign in would open by itself once the code arrives, so it isn't stored.
    const block = key === "review_access" && enabled ? reviewAccessBlock() : null;
    if (block) throw new AppError("CONFLICT", `It can't be turned on. ${REVIEW_ACCESS_WHY[block]}`);
    const result = await setFlag(scope, { key, enabled, base }, tx);
    afterCommit(() => {
      requestLogger(requestId, { action: "flags.set" }).info(
        { key, enabled },
        "feature flag changed",
      );
    });
    if (key === "review_access") afterCommit(() => reviewSwitchSet(enabled, scope.userId));
    return result;
  },
});
