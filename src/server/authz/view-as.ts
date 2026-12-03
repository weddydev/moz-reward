import "server-only";
import { VIEW_AS_ROLES } from "@/server/portal/decide";
import { type OpenViewSession, readOpenViewSession } from "@/server/repos/view-as";
import { mintAdminScope, mintViewAsScope, type ViewAsScope } from "./scope";
import type { Principal } from "./policies";

/**
 * View as shop, authorisation side (P2-12 step C, plan §3). The shop page gate calls these; nothing else mints a
 * `ViewAsScope`. The lookup runs only for an admin owner/support with no active shop membership [10] and a known
 * auth session; it reads the caller's own open row from this session only (RLS: own rows), and the gate's
 * decision (`decideRouteGate`: allowlist, MFA, 2 h cap, role) runs before the view is used for anything.
 */
type ViewAsRole = (typeof VIEW_AS_ROLES)[number];
const isViewAsRole = (r: Principal["adminRole"]): r is ViewAsRole =>
  r !== null && (VIEW_AS_ROLES as readonly string[]).includes(r);

export async function lookupViewSession(p: Principal | null): Promise<OpenViewSession | null> {
  if (!p || !isViewAsRole(p.adminRole) || p.shopRoles.length > 0 || !p.sessionId) return null;
  return readOpenViewSession(mintAdminScope({ userId: p.userId, role: p.adminRole }), p.sessionId);
}

/** The read-only scope of an allowed view (after `decideRouteGate` allowed it). */
export function viewAsScopeFor(p: Principal, view: OpenViewSession): ViewAsScope {
  if (!isViewAsRole(p.adminRole)) throw new Error("view-as: not an admin owner/support");
  return mintViewAsScope({
    userId: p.userId,
    adminRole: p.adminRole,
    shopId: view.shopId,
    viewSessionId: view.id,
  });
}
