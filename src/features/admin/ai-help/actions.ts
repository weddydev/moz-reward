"use server";

import { z } from "zod";
import { AI_CAP_MAX_PENCE } from "@/lib/ai-cap";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { setAiDailyCap } from "@/server/services/ai-cap";

/** The admin owner sets AI review help's daily spend cap (P3-02). RLS refuses every other role as well. */
export const setAiDailyCapAction = defineAction({
  name: "ai-help.set-cap",
  input: z.object({ pence: z.number().int().min(0).max(AI_CAP_MAX_PENCE) }).strict(),
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: async ({ pence }, scope, { tx }) => {
    if (!tx) throw new Error("ai-help.set-cap runs in a transaction");
    return setAiDailyCap(scope, pence, tx);
  },
  audit: (_input, _ctx, { from, to }) => ({
    action: "ai_help.cap_set",
    entity: "content_setting",
    entityId: "ai_daily_cap_pence",
    meta: { from, to },
  }),
});
