import { setReviewHelpDailyAction } from "@/features/admin/content/review-help-actions";
import { authzMatrix } from "./harness";

/** P3-02b (C-205): review help's drafts per customer per day are the admin owner's alone to change. */
authzMatrix("setReviewHelpDailyAction", {
  allow: ["admin_owner"],
  run: () => setReviewHelpDailyAction({ perUser: 7 }),
});
