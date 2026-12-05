import "server-only";
import { systemScope } from "@/server/authz/scope";
import { transaction } from "@/server/repos/_base";
import { switchFlagOff } from "@/server/repos/flags";
import { opsAlert } from "@/server/security/alert";
import { aiCutOffPending, finishAiCutOff } from "@/server/services/ai-budget";
import { audit } from "@/server/services/audit";

const CUT_OFF_SCOPE = systemScope("worker: AI review help reached its daily cap");

/**
 * `notifications:ai-cap-reached` (P3-02): a customer's request queues it, so it trusts only that day's latch. It reads
 * the stored flag, because the worker has no AI key and `isEnabled` is always false here. Runs once per day reached: a
 * replayed job can't undo an owner who turned the flag back on.
 */
export async function switchOffAiHelp(day: string): Promise<{ day: string; handled: boolean }> {
  if (!(await aiCutOffPending(day))) return { day, handled: false };
  await transaction(CUT_OFF_SCOPE, async (tx) => {
    if (!(await switchFlagOff(CUT_OFF_SCOPE, "ai_review_help", tx))) return;
    await audit(tx, {
      actor: CUT_OFF_SCOPE,
      action: "feature_flag.set",
      entity: "feature_flag",
      entityId: "ai_review_help",
      meta: { enabled: false, reason: "daily_cap_reached", day },
    });
  });
  const handled = await finishAiCutOff(day);
  if (handled) opsAlert("ai.cap_reached", { day });
  return { day, handled };
}
