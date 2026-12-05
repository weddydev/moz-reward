import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { readAdminOverview } from "@/server/services/admin-overview";
import { authzMatrix } from "./harness";

/**
 * P2-15 (plan §1, §6): the admin Overview opens for every admin role (each sees its own sections: the definer and the
 * view model drop the rest, tests/integration/admin-overview.test.ts); shop teams, customers, anonymous callers and an
 * admin without two-step verification are refused by the admin gate the page uses. View-as sessions act as their
 * admin role (the harness's rule).
 */
authzMatrix("service readAdminOverview (/admin)", {
  allow: ["admin_owner", "admin_support", "admin_moderator", "admin_finance"],
  run: async () => {
    try {
      const scope = await requireAdminRole(
        ["owner", "support", "moderator", "finance"],
        await currentPrincipal(),
      );
      return { ok: true as const, data: await readAdminOverview(scope) };
    } catch (err) {
      if (isAppError(err))
        return { ok: false as const, error: { code: err.code, message: err.message } };
      throw err;
    }
  },
});
