import { vi } from "vitest";
import { newId } from "@/lib/id";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { authzMatrix } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { exitViewAsAction, startViewAsAction } =
  await import("@/features/admin/shops/view-as-actions");

/**
 * P2-12 view as shop (plan §1): only admin owner/support start or exit a read-only view of a shop; moderators,
 * finance, shop teams, customers and anonymous callers are refused. A random shop id takes an allowed admin to the
 * lookup (NOT_FOUND); exiting with no open view is a no-op. What allowed calls do, and that every shop action and
 * route stays FORBIDDEN inside a view: tests/integration/view-as.test.ts.
 */
const VIEWERS = ["admin_owner", "admin_support"] as const;

/** The matrix principals carry no auth session id; a view is bound to one, so give them one. */
async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: newId() } : null, fn);
}

authzMatrix("startViewAsAction", {
  allow: VIEWERS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => startViewAsAction({ shopId: newId() })),
});

authzMatrix("exitViewAsAction", {
  allow: VIEWERS,
  run: () => exitViewAsAction({}),
});
