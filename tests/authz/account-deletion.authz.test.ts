import { deleteMyAccountAction } from "@/features/me/actions";
import { authzMatrix } from "./harness";

/**
 * P5-01 step B (plan §2 [1]): deleting one's own account. Only a customer account passes the policy: every shop role
 * (other shop or own, with or without MFA) and every admin role (viewing or not) is refused before anything runs, and
 * signed out is refused too. The matrix world's accounts all have a password, which the definer counts as a business
 * account, so the customer and the inactive staffer (no active seat) get the definer's CONFLICT and nothing changes.
 * A real deletion, the stale-sign-in refusal and each business refusal are proven with real rows in
 * tests/integration/account-deletion.test.ts.
 */
authzMatrix("deleteMyAccountAction", {
  allow: ["customer", "staff_own_shop_inactive"],
  allowCodes: ["CONFLICT"],
  run: () => deleteMyAccountAction({ understood: true }),
});
