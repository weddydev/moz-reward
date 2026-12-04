import { vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { readAdminCustomerDetail } from "@/server/services/admin-customers";
import { authzMatrix } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { blockCustomerAction, searchCustomersAction, unblockCustomerAction } =
  await import("@/features/admin/customers/actions");

/**
 * P2-13 (plan §1): the Customers lookup, a customer's page, block and unblock are for admin owner and support
 * only; moderators, finance, shop teams, customers, anonymous callers and view-as sessions are refused. A random
 * account id takes an allowed admin to the definer's lookup (NOT_FOUND). What allowed calls do (sessions ended,
 * sign-in refused, the reason kept out of audit): tests/integration/admin-customers.test.ts.
 */
const ACTORS = ["admin_owner", "admin_support"] as const;
const REASON = "Repeated abuse reported by three shops.";

/** A service read behind the admin gate the pages use (any admin role), as an action-shaped result. */
async function adminService(run: (scope: AdminScope) => Promise<unknown>) {
  try {
    const scope = await requireAdminRole(
      ["owner", "support", "moderator", "finance"],
      await currentPrincipal(),
    );
    return { ok: true as const, data: await run(scope) };
  } catch (err) {
    if (isAppError(err))
      return { ok: false as const, error: { code: err.code, message: err.message } };
    throw err;
  }
}

authzMatrix("searchCustomersAction", {
  allow: ACTORS,
  run: () => searchCustomersAction({ q: "Nobody Here", filter: "", after: null }),
});

authzMatrix("blockCustomerAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => blockCustomerAction({ userId: newId(), reason: REASON }),
});

authzMatrix("unblockCustomerAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => unblockCustomerAction({ userId: newId(), reason: REASON }),
});

authzMatrix("service readAdminCustomerDetail (customer page)", {
  allow: ACTORS,
  run: () => adminService((scope) => readAdminCustomerDetail(scope, newId())),
});
