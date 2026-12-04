import { setAiDailyCapAction } from "@/features/admin/ai-help/actions";
import { authzMatrix } from "./harness";

/** P3-02: AI review help's spend cap is the admin owner's alone. */
authzMatrix("setAiDailyCapAction", {
  allow: ["admin_owner"],
  run: () => setAiDailyCapAction({ pence: 150 }),
});
