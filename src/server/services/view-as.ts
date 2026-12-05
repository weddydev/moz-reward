import "server-only";
import { parseShopId } from "@/lib/brand";
import type { Principal } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { VIEW_AS_ROLES } from "@/server/portal/decide";
import { closeViewSession, openViewSession } from "@/server/repos/view-as";

/**
 * View as shop: start and exit (P2-12 step C, plan §3). Both are admin actions (POST only [16]); the page gate does
 * the rest. The database is the wall behind these checks: RLS (owner/support, own rows) and the guard (a live own
 * session, no shop membership, database times).
 */
export const VIEW_AS_MESSAGES = {
  member:
    "You're on a shop's team, so you can't view shops as an admin. Use an admin account with no shop role.",
  gone: "This shop can't be viewed: it doesn't exist or has been archived.",
} as const;

export async function startViewAs(
  scope: AdminScope,
  principal: Principal,
  shopId: string,
): Promise<{ viewSessionId: string; expiresAt: Date }> {
  if (!(VIEW_AS_ROLES as readonly string[]).includes(scope.role)) throw new AppError("FORBIDDEN");
  if (principal.shopRoles.length > 0) throw new AppError("FORBIDDEN", VIEW_AS_MESSAGES.member);
  if (!principal.sessionId) throw new AppError("REAUTH_REQUIRED");
  const id = parseShopId(shopId);
  if (!id) throw new AppError("NOT_FOUND", VIEW_AS_MESSAGES.gone);
  const row = await openViewSession(scope, { shopId: id, authSessionId: principal.sessionId });
  if (!row) throw new AppError("NOT_FOUND", VIEW_AS_MESSAGES.gone);
  return { viewSessionId: row.id, expiresAt: row.expiresAt };
}

/** Ends the caller's open view; the shop it was of (to go back to), or null when none was open. */
export function exitViewAs(scope: AdminScope): Promise<{ shopId: string } | null> {
  return closeViewSession(scope, { reason: "exit" });
}

/** The gate's lazy end of a view whose 30 minutes are over [20]. */
export function endExpiredView(
  scope: AdminScope,
  viewSessionId: string,
): Promise<{ shopId: string } | null> {
  return closeViewSession(scope, { viewSessionId, reason: "expired" });
}
