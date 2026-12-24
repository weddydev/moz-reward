"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { requestLogger } from "@/server/log";
import { FLAG_KEYS, type FlagChange, setFlag } from "@/server/services/flags";

/**
 * Super admin → Content settings: set a feature flag to the value asked for (never "the other one", so a repeated send
 * changes nothing). `base` is the version the page showed: starting something again from an old page is refused, a stop
 * never is (`setFlag`). The reference action for the template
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
    .strict(),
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
    const result = await setFlag(scope, { key, enabled, base }, tx);
    afterCommit(() => {
      requestLogger(requestId, { action: "flags.set" }).info(
        { key, enabled },
        "feature flag changed",
      );
    });
    return result;
  },
});
