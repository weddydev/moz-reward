import "server-only";
import { PASSKEY_REQUIRED_MESSAGE } from "@/lib/passkeys";
import { AppError, type AppErrorCode } from "@/server/errors";
import { currentAdminAccess } from "@/server/security/admin-access";
import {
  type AdminRole,
  type Decision,
  type DenyReason,
  type Principal,
  type ShopRole,
  decideAccountDeletion,
  decideAdminRole,
  decideOwnSecurity,
  decideCustomer,
  decideMarketCustomer,
  decideShopRole,
  decideStaffAwardLimit,
} from "./policies";
import { currentPrincipal } from "./principal";
import {
  type AdminScope,
  type CustomerScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type ShopScope,
} from "./scope";

export * from "./policies";
export {
  type AdminScope,
  auditActor,
  type CustomerScope,
  isViewAs,
  readsAsOwner,
  type Scope,
  type ShopReadScope,
  type ShopScope,
  type SystemScope,
  systemScope,
  type ViewAsScope,
} from "./scope";

/** Deny reason → error code; messages come from the one map in server/errors.ts. */
const CODES: Record<DenyReason, AppErrorCode> = {
  unauthenticated: "UNAUTHENTICATED",
  mfa_required: "MFA_REQUIRED",
  session_expired: "REAUTH_REQUIRED",
  forbidden: "FORBIDDEN",
  over_limit: "LIMIT_REACHED",
  passkey_required: "FORBIDDEN",
};

/** Message overrides where the code's default would be too vague for this decision. */
const OVERRIDES: Partial<Record<DenyReason, string>> = {
  over_limit: "This award is above your limit. Ask the shop owner to approve it.",
  passkey_required: PASSKEY_REQUIRED_MESSAGE,
};

function unwrap<T>(d: Decision<T>): T {
  if (d.ok) return d.value;
  throw new AppError(CODES[d.reason], OVERRIDES[d.reason]);
}

/**
 * Every server action / route handler calls one of these before touching data. Each returns a branded scope,
 * the only thing repositories accept (src/server/repos/_base.ts).
 */
export async function requireCustomer(principal?: Principal | null): Promise<CustomerScope> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  return mintCustomerScope(unwrap(decideCustomer(p)));
}

/** P4-01: a customer account in the marketplace (staff and admin accounts refused, `decideMarketCustomer`). */
export async function requireMarketCustomer(principal?: Principal | null): Promise<CustomerScope> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  return mintCustomerScope(unwrap(decideMarketCustomer(p)));
}

/** P5-01: deleting one's own account (`decideAccountDeletion`): the scope plus the session facts the service checks. */
export async function requireAccountDeletion(principal?: Principal | null): Promise<{
  scope: CustomerScope;
  sessionCreatedAt: Date;
  sessionId: string | null;
}> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  const { userId, sessionCreatedAt, sessionId } = unwrap(decideAccountDeletion(p));
  return { scope: mintCustomerScope({ userId }), sessionCreatedAt, sessionId };
}

/**
 * Any signed-in user acting on their own account (e.g. signed-in devices), with the current session's id so
 * "this device" can be told apart. Same allow rule as requireCustomer: the user id always comes from the session.
 */
export async function requireOwnAccount(principal?: Principal | null): Promise<{
  scope: CustomerScope;
  sessionId: string | null;
  /** P5-01: when this session signed in (a phone change wants it recent); null without one. */
  sessionCreatedAt: Date | null;
}> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  return {
    scope: mintCustomerScope(unwrap(decideCustomer(p))),
    sessionId: p?.sessionId ?? null,
    sessionCreatedAt: p?.sessionCreatedAt ?? null,
  };
}

export async function requireShopRole(
  shopId: string,
  roles: ReadonlyArray<ShopRole>,
  principal?: Principal | null,
): Promise<ShopScope> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  return mintShopScope(unwrap(decideShopRole(p, shopId, roles)));
}

/** Awarding points: a shop role, and for staff an award within their per-award limit (else LIMIT_REACHED). */
export async function requireStaffAwardLimit(
  shopId: string,
  points: number,
  principal?: Principal | null,
): Promise<ShopScope> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  return mintShopScope(unwrap(decideStaffAwardLimit(p, shopId, points)));
}

/** P5-07: a staff or admin account managing its own passkeys (MFA session; see `decideOwnSecurity`). */
export async function requireOwnSecurity(
  principal?: Principal | null,
): Promise<{ scope: CustomerScope; sessionId: string }> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  const { userId, sessionId } = unwrap(decideOwnSecurity(p));
  return { scope: mintCustomerScope({ userId }), sessionId };
}

export async function requireAdminRole(
  roles: ReadonlyArray<AdminRole>,
  principal?: Principal | null,
): Promise<AdminScope> {
  const p = principal === undefined ? await currentPrincipal() : principal;
  // C-24: the allowlist is part of the decision, on the principal's own client address.
  const { allowlist } = await currentAdminAccess();
  return mintAdminScope(unwrap(decideAdminRole(p, roles, new Date(), allowlist)));
}
