import "server-only";
import { BREAK_GLASS_SESSION_MAX_MS } from "@/lib/break-glass";
import { type AdminAllowlist, adminAddressAllowed } from "@/server/security/admin-allowlist";
/**
 * Pure authorisation decisions (no I/O) so every role × action combination is unit-testable.
 * Deny by default. SECURITY.md §3.
 */
export type ShopRole = "owner" | "staff";
export type AdminRole = "owner" | "support" | "moderator" | "finance";

export type Principal = {
  userId: string;
  /** Session was created by TOTP/backup code/passkey verification. */
  mfaVerified: boolean;
  sessionCreatedAt: Date;
  /** Current session id (marks "this device" in the session list); absent for synthetic test principals. */
  sessionId?: string;
  /** Active staff memberships only; perAwardLimit null = no cap (owners always uncapped). */
  shopRoles: ReadonlyArray<{ shopId: string; role: ShopRole; perAwardLimit: number | null }>;
  /** Active admin role, or null. */
  adminRole: AdminRole | null;
  /**
   * P5-07 (plan row 6): the account has at least one registered passkey. An admin owner without one reaches only the
   * enrolment page (`passkey_required`); read for every principal so no caller can forget it.
   */
  hasPasskey: boolean;
  /**
   * P5-07 (plan row 7): the sealed break-glass owner. Exempt from the passkey rule (it exists for when the owners'
   * own factors are lost), its session ends 30 min after sign-in. Absent = false (synthetic test principals).
   */
  breakGlass?: boolean;
  /**
   * TEMPORARY T-21: the seeded demo admin owner on staging/local/test (`demoPasskeyExempt`, set by `loadPrincipal`
   * only). Exempt from the passkey rule; absent = false, so the rule fails closed.
   */
  demoPasskeyExempt?: boolean;
  /**
   * The request's client address (`clientIp`: an IP, or the "local" / "unknown" placeholders); absent for
   * synthetic principals. Only the admin IP allowlist reads it (C-24), and it refuses a missing one.
   */
  clientIp?: string;
};

export type DenyReason =
  | "unauthenticated"
  | "mfa_required"
  | "session_expired"
  | "forbidden"
  | "over_limit"
  | "passkey_required";
export type Decision<T = undefined> = { ok: true; value: T } | { ok: false; reason: DenyReason };

export const STAFF_SESSION_MAX_MS = 12 * 60 * 60 * 1000;
export const ADMIN_SESSION_MAX_MS = 2 * 60 * 60 * 1000;
export { BREAK_GLASS_SESSION_MAX_MS } from "@/lib/break-glass";

const allow = <T>(value: T): Decision<T> => ({ ok: true, value });
const deny = (reason: DenyReason): Decision<never> => ({ ok: false, reason });

export function decideCustomer(p: Principal | null): Decision<{ userId: string }> {
  if (!p) return deny("unauthenticated");
  return allow({ userId: p.userId });
}

/**
 * P4-01 (plan §7): the marketplace is for customer accounts. An account with an active shop role or an admin role is
 * refused (staff and admin accounts are business accounts, MFA-bound; they never list, upload or block as sellers).
 */
export function decideMarketCustomer(p: Principal | null): Decision<{ userId: string }> {
  if (!p) return deny("unauthenticated");
  if (p.adminRole !== null || p.shopRoles.length > 0) return deny("forbidden");
  return allow({ userId: p.userId });
}

/**
 * P5-01 (plan §2 [1]): deleting one's own account. A customer account only: an active shop role or any admin role is
 * refused (support deletes business accounts through a deletion request). The definer `customer_deletion_start`
 * decides again in the database, and also refuses a password (a business account still enrolling). The service
 * checks the fresh sign-in against `sessionCreatedAt`.
 */
export function decideAccountDeletion(
  p: Principal | null,
): Decision<{ userId: string; sessionCreatedAt: Date; sessionId: string | null }> {
  if (!p) return deny("unauthenticated");
  if (p.adminRole !== null || p.shopRoles.length > 0) return deny("forbidden");
  return allow({
    userId: p.userId,
    sessionCreatedAt: p.sessionCreatedAt,
    sessionId: p.sessionId ?? null,
  });
}

/**
 * P5-07 (plan row 6): a staff or admin account managing its own passkeys on the security page. Needs the MFA session
 * (and the role's session limit, applied when the session is read); deliberately **not** the admin owner's passkey
 * rule, since adding the first passkey is how an owner gets past it. Customers have no passkeys (no MFA session).
 */
export function decideOwnSecurity(
  p: Principal | null,
): Decision<{ userId: string; sessionId: string }> {
  if (!p) return deny("unauthenticated");
  if (p.adminRole === null && p.shopRoles.length === 0) return deny("forbidden");
  if (!p.mfaVerified) return deny("mfa_required");
  if (!p.sessionId) return deny("session_expired");
  return allow({ userId: p.userId, sessionId: p.sessionId });
}

export function decideShopRole(
  p: Principal | null,
  shopId: string,
  roles: ReadonlyArray<ShopRole>,
  now: Date = new Date(),
): Decision<{ userId: string; shopId: string; role: ShopRole }> {
  if (!p) return deny("unauthenticated");
  const membership = p.shopRoles.find((r) => r.shopId === shopId);
  if (!membership || !roles.includes(membership.role)) return deny("forbidden");
  if (!p.mfaVerified) return deny("mfa_required");
  if (now.getTime() - p.sessionCreatedAt.getTime() > STAFF_SESSION_MAX_MS) {
    return deny("session_expired");
  }
  return allow({ userId: p.userId, shopId, role: membership.role });
}

/**
 * Awarding points at a shop (PRODUCT §5): any shop role may award; staff are capped by their per-award limit
 * (owners never are). Over the limit → "over_limit", so the caller can route the award to owner approval.
 */
export function decideStaffAwardLimit(
  p: Principal | null,
  shopId: string,
  points: number,
  now: Date = new Date(),
): Decision<{ userId: string; shopId: string; role: ShopRole }> {
  const base = decideShopRole(p, shopId, ALL_SHOP_ROLES, now);
  if (!base.ok) return base;
  if (!Number.isSafeInteger(points) || points <= 0) return deny("forbidden");
  if (base.value.role === "owner") return base;
  const limit = p?.shopRoles.find((r) => r.shopId === shopId)?.perAwardLimit ?? null;
  return limit !== null && points > limit ? deny("over_limit") : base;
}

/**
 * `allowlist` is the admin IP allowlist (C-24, `env().ADMIN_IP_ALLOWLIST`; null = none). It is decided here,
 * on the principal's own client address, so no caller can check the role and forget the address. An off-list
 * admin is plain "forbidden", before MFA and session age: they get the 403 page, not a path to enrol.
 */
export function decideAdminRole(
  p: Principal | null,
  roles: ReadonlyArray<AdminRole>,
  now: Date = new Date(),
  allowlist: AdminAllowlist | null = null,
): Decision<{ userId: string; role: AdminRole }> {
  if (!p) return deny("unauthenticated");
  if (!p.adminRole || !roles.includes(p.adminRole)) return deny("forbidden");
  if (!adminAddressAllowed(allowlist, p.clientIp ?? "")) return deny("forbidden");
  if (!p.mfaVerified) return deny("mfa_required");
  const maxMs = p.breakGlass === true ? BREAK_GLASS_SESSION_MAX_MS : ADMIN_SESSION_MAX_MS;
  if (now.getTime() - p.sessionCreatedAt.getTime() > maxMs) {
    return deny("session_expired");
  }
  // P5-07 (plan row 6, decision 8; MED-10): the super admin (owner) holds a phishing-resistant factor. Decided here,
  // so pages, actions, route handlers and SSE streams all refuse alike; the gate sends the owner to enrolment. The
  // break-glass owner is exempt (decision 1): it alerts on every sign-in instead. So is the seeded demo admin owner
  // outside production (TEMPORARY T-21, human 16 Dec 2026): `demoPasskeyExempt` is true only there.
  if (
    p.adminRole === "owner" &&
    !p.hasPasskey &&
    p.breakGlass !== true &&
    p.demoPasskeyExempt !== true
  ) {
    return deny("passkey_required");
  }
  return allow({ userId: p.userId, role: p.adminRole });
}

export const ALL_ADMIN_ROLES: ReadonlyArray<AdminRole> = [
  "owner",
  "support",
  "moderator",
  "finance",
];
export const ALL_SHOP_ROLES: ReadonlyArray<ShopRole> = ["owner", "staff"];
