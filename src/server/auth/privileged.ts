import "server-only";
import { and, eq, sql } from "drizzle-orm";
import {
  ADMIN_SESSION_MAX_MS,
  BREAK_GLASS_SESSION_MAX_MS,
  STAFF_SESSION_MAX_MS,
} from "@/server/authz/policies";
import { type AuthScope, authScope, type SystemScope } from "@/server/authz/scope";
import { accounts, adminMembers, shopStaff, users } from "@/server/db/schema";
import { poolFor } from "@/server/repos/_base";
import { reviewAccessOpen } from "./review-access";
import { REVIEW_SESSION_MAX_MS, REVIEW_USER_ID } from "./review-account";
import { SYNTHETIC_SESSION_MAX_MS, SYNTHETIC_USER_ID } from "./synthetic-account";

/** Identity lookups run before any user scope exists, as `moz_auth` (P0-20). */
const IDENTITY = authScope(
  "identity: which roles a user or email has, before any session scope exists",
);

/**
 * Admin, staff (incl. anyone with a password credential: only staff/admins have one, public sign-up is off),
 * or neither. Admin wins (shorter session limit).
 * Inactive staff rows count too, so a suspended member can't fall back to a customer-style sign-in.
 */
export async function privilegedKind(
  userId: string,
  scope: AuthScope | SystemScope = IDENTITY,
): Promise<"admin" | "staff" | null> {
  const db = (): ReturnType<typeof poolFor> => poolFor(scope);
  const [staff, admin, credential] = await Promise.all([
    db().select({ id: shopStaff.id }).from(shopStaff).where(eq(shopStaff.userId, userId)).limit(1),
    db()
      .select({ id: adminMembers.userId })
      .from(adminMembers)
      .where(eq(adminMembers.userId, userId))
      .limit(1),
    db()
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")))
      .limit(1),
  ]);
  if (admin.length > 0) return "admin";
  return staff.length > 0 || credential.length > 0 ? "staff" : null;
}

/**
 * P5-07 (plan row 7): whether the user holds the sealed break-glass admin row (active or not). One indexed probe.
 */
export async function isBreakGlassUser(
  userId: string,
  scope: AuthScope | SystemScope = IDENTITY,
): Promise<boolean> {
  const [row] = await poolFor(scope)
    .select({ id: adminMembers.userId })
    .from(adminMembers)
    .where(and(eq(adminMembers.userId, userId), eq(adminMembers.breakGlass, true)))
    .limit(1);
  return row !== undefined;
}

/**
 * The absolute session limit of a staff/admin account (SECURITY §2: staff 12 h, admin 2 h; P5-07: the break-glass
 * owner 30 min), or null for a customer. Every place that ends a privileged session reads it from here.
 */
export async function privilegedSessionMaxMs(
  userId: string,
  scope: AuthScope | SystemScope = IDENTITY,
): Promise<number | null> {
  const kind = await privilegedKind(userId, scope);
  if (kind === "staff") return STAFF_SESSION_MAX_MS;
  if (kind !== "admin") return null;
  return (await isBreakGlassUser(userId, scope))
    ? BREAK_GLASS_SESSION_MAX_MS
    : ADMIN_SESSION_MAX_MS;
}

export async function isPrivilegedUser(userId: string): Promise<boolean> {
  return (await privilegedKind(userId)) !== null;
}

/** The staff/admin account behind an email, or null (no such user, or a customer). */
export async function privilegedUserByEmail(
  email: string,
): Promise<{ id: string; email: string; kind: "admin" | "staff" } | null> {
  // lower(email) matches users_email_lower_uq: raw inserts may keep mixed case, and this check must not fail open.
  const normalized = email.trim().toLowerCase();
  const [user] = await poolFor(IDENTITY)
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(sql`lower(${users.email}) = ${normalized}`)
    .limit(1);
  if (!user) return null;
  const kind = await privilegedKind(user.id);
  return kind ? { id: user.id, email: user.email, kind } : null;
}

/** Same check by email, for flows that start before there is a session (email links). */
export async function isPrivilegedEmail(email: string): Promise<boolean> {
  return (await privilegedUserByEmail(email)) !== null;
}

/**
 * Whether a session has outlived its role's limit (break-glass 30 min, admin 2 h, staff 12 h; the synthetic checks'
 * account 15 min; other customers never).
 * Only sessions older than the shortest limit need a role lookup, so most requests cost nothing extra.
 */
export async function sessionPastRoleLimit(
  userId: string,
  createdAt: Date,
  now: number = Date.now(),
): Promise<boolean> {
  const age = now - createdAt.getTime();
  // P5-12 step D (design check M1): the synthetic checks' account, whatever its session row's expiry says.
  if (userId === SYNTHETIC_USER_ID) return age > SYNTHETIC_SESSION_MAX_MS;
  // W7 (A2): the review account's session ends after 2 h, and at once when the switch goes off.
  if (userId === REVIEW_USER_ID) return age > REVIEW_SESSION_MAX_MS || !(await reviewAccessOpen());
  if (age <= BREAK_GLASS_SESSION_MAX_MS) return false;
  const maxMs = await privilegedSessionMaxMs(userId);
  return maxMs !== null && age > maxMs;
}

/**
 * The admin account behind an email (any admin row, active or not), or null. One query of the same shape for
 * every email, so the admin IP allowlist check (C-24) costs the same whether the address is an admin's, a
 * staff member's or unknown.
 */
export async function adminUserIdByEmail(email: string): Promise<string | null> {
  const normalized = email.trim().toLowerCase();
  const [row] = await poolFor(IDENTITY)
    .select({ id: users.id })
    .from(users)
    .innerJoin(adminMembers, eq(adminMembers.userId, users.id))
    .where(sql`lower(${users.email}) = ${normalized}`)
    .limit(1);
  return row?.id ?? null;
}
