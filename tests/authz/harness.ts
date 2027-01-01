/**
 * Authorisation matrix harness (SECURITY.md §3, TESTING.md §1).
 *
 * Every server action / route handler gets one `authzMatrix(...)` call listing which roles may run it.
 * The harness runs the action as each role with real DB-backed principals and asserts allow/deny.
 * `coverage.test.ts` fails if an exported action has no matrix entry.
 */
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { currentPrincipal, loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { adminViewSessions, sessions, shops } from "@/server/db/schema";
import { type AppErrorCode, isAppError } from "@/server/errors";
import { openViewSession } from "@/server/repos/view-as";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeAdmin, makeShop, makeStaff, makeUser } from "../fixtures/factories";

export const ROLES = [
  "anonymous",
  "customer",
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "owner_own_shop_no_mfa",
  "staff_own_shop_inactive",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
  "admin_owner_no_mfa",
  // P2-12 (C-120): an admin owner/support with an open read-only view of shop A, from a real session. A view
  // changes nothing an action or route allows: each expects exactly what its admin role expects without one.
  "admin_owner_viewing",
  "admin_support_viewing",
  // W7 (C-327): Google Play's review account. Every entry refuses it, whatever its `allow` says, except REVIEW_MAY.
  "review_account",
] as const;
export type Role = (typeof ROLES)[number];

/** The role a viewing column must behave as (P2-12: actions and routes read memberships, never the view). */
export const VIEWING_AS: Partial<Record<Role, Role>> = {
  admin_owner_viewing: "admin_owner",
  admin_support_viewing: "admin_support",
};

/**
 * W7 (A4): the entries the review account gets through, each on its own rows only. A new action or route is refused for
 * it without a line here; the allowed actions that name a target aim at another shop in the matrix, so they are refused
 * too (their own-target side: `tests/integration/review-actions.test.ts`).
 */
const REVIEW_MAY: ReadonlySet<string> = new Set([
  "moreListingsAction",
  "nearListingsAction",
  "createListingAction",
  "editListingAction",
  "renewListingAction",
  "markListingSoldAction",
  "deleteListingAction",
  "setListingPhoneHiddenAction",
  "startGameAction",
  "submitGameScoreAction",
  "POST /api/market/uploads",
  "POST /api/market/uploads/submit",
  "GET /api/market/uploads/state",
  "GET /api/market/uploads/preview",
  "moreOffersAction",
  "nearMeAction",
  "showClaimCodeAction",
  "createRedeemCodeAction",
  "redeemCodeStatusAction",
  "markNotificationReadAction",
  "markAllNotificationsReadAction",
  "subscribePush",
  "pushRestorable",
  "unsubscribePush",
  "GET /api/me/member-qr",
  "GET /api/me/wallet-snapshot",
  "POST /api/me/celebration",
  "GET /api/sse/me",
  // An emailed link's token is the credential, not the session; no mail goes to the review account.
  "POST /api/account/recovery/confirm",
  "POST /api/account/recovery/cancel",
  "POST /api/data-export",
  "GET /api/email/weekly-unsubscribe",
  "POST /api/email/weekly-unsubscribe",
]);

export type World = {
  /** The shop the action targets ("own shop"). */
  shopA: { id: ShopId };
  /** Another shop (cross-shop attacks come from here). */
  shopB: { id: ShopId };
  principals: Record<Role, Principal | null>;
};

/** Codes that mean "the policy said no". LIMIT_REACHED is a policy outcome too (per-award limit). */
export const DENIED = new Set([
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "MFA_REQUIRED",
  "REAUTH_REQUIRED",
  "LIMIT_REACHED",
]);

/**
 * Verdict for one role case; null = as expected. "allow" means success, or one of the business codes the
 * spec lists (never INTERNAL, never a denial). "deny" must be a policy denial, not any failure.
 */
export function matrixVerdict(
  expected: "allow" | "deny",
  result: ActionResult<unknown>,
  allowCodes: ReadonlyArray<AppErrorCode> = [],
): string | null {
  if (expected === "allow") {
    if (result.ok) return null;
    // Only the business outcomes the spec declares count as "allowed" (e.g. NOT_FOUND for a random id).
    return allowCodes.includes(result.error.code)
      ? null
      : `expected allow, got ${result.error.code}${result.error.code === "INTERNAL" ? " (the action crashed)" : ""}`;
  }
  if (result.ok) return "expected deny, but the action succeeded";
  return DENIED.has(result.error.code)
    ? null
    : `expected a policy denial, got ${result.error.code}`;
}

type AllowCodes = ReadonlyArray<AppErrorCode> | Partial<Record<Role, ReadonlyArray<AppErrorCode>>>;

/** The business codes one role may meet: the shared list, or its own (none when it isn't named). */
export function allowCodesFor(
  codes: AllowCodes | undefined,
  role: Role,
): ReadonlyArray<AppErrorCode> {
  if (codes === undefined) return [];
  return isShared(codes) ? codes : (codes[role] ?? []);
}
const isShared = (codes: AllowCodes): codes is ReadonlyArray<AppErrorCode> => Array.isArray(codes);

let worldPromise: Promise<World> | undefined;

async function principalFor(userId: string, mfaVerified = true) {
  return loadPrincipal({ userId, mfaVerified, sessionCreatedAt: new Date() });
}

/**
 * A viewing admin's principal: a fresh session row and an open view of `shopId` from it (P2-12). Called again when
 * an earlier case (a sign-out or revoke action) ended the view, so every viewing case really runs under a view.
 */
async function viewingPrincipal(userId: string, role: "owner" | "support", shopId: ShopId) {
  const [session] = await db()
    .insert(sessions)
    .values({ userId, token: `authz_${newId()}`, expiresAt: new Date(Date.now() + 3_600_000) })
    .returning({ id: sessions.id, createdAt: sessions.createdAt });
  if (!session) throw new Error("harness: no session");
  const view = await openViewSession(mintAdminScope({ userId, role }), {
    shopId,
    authSessionId: session.id,
  });
  if (!view) throw new Error("harness: no view");
  return loadPrincipal({
    userId,
    mfaVerified: true,
    sessionCreatedAt: session.createdAt,
    sessionId: session.id,
  });
}

/** Re-opens a viewing column's view when an earlier case ended it (its session deleted, or replaced). */
async function ensureViewing(w: World, role: Role): Promise<void> {
  const p = w.principals[role];
  if (!VIEWING_AS[role] || !p?.sessionId || !p.adminRole) return;
  const [open] = await db()
    .select({ id: adminViewSessions.id })
    .from(adminViewSessions)
    .where(
      and(eq(adminViewSessions.authSessionId, p.sessionId), isNull(adminViewSessions.endedAt)),
    );
  if (open) return;
  const viewRole = p.adminRole === "owner" ? "owner" : "support";
  w.principals[role] = await viewingPrincipal(p.userId, viewRole, w.shopA.id);
}

async function buildWorld(): Promise<World> {
  const [shopA, shopB] = await Promise.all([
    makeShop({ name: "Authz A" }),
    makeShop({ name: "Authz B" }),
  ]);
  // Every test file starts on emptied tables (`setup.integration.ts`), so the migration's review rows are gone too.
  await ensureReviewAccount();
  const user = async () => (await makeUser()).id;

  const ids = {
    // Like a real customer: no password (only team accounts have one, `privilegedKind`).
    customer: (await makeUser({ password: null })).id,
    staffB: await user(),
    ownerB: await user(),
    staffA: await user(),
    ownerA: await user(),
    staffAInactive: await user(),
  };
  await makeStaff(shopB.id, ids.staffB, "staff", { perAwardLimit: 200 });
  await makeStaff(shopB.id, ids.ownerB, "owner");
  await makeStaff(shopA.id, ids.staffA, "staff", { perAwardLimit: 200 });
  await makeStaff(shopA.id, ids.ownerA, "owner");
  await makeStaff(shopA.id, ids.staffAInactive, "staff", { active: false });

  const admins: Partial<Record<AdminRole, string>> = {};
  for (const role of ["owner", "support", "moderator", "finance"] as const) {
    admins[role] = await user();
    await makeAdmin(admins[role], role);
  }
  const viewers = { owner: await user(), support: await user() };
  await makeAdmin(viewers.owner, "owner");
  await makeAdmin(viewers.support, "support");

  return {
    shopA,
    shopB,
    principals: {
      anonymous: null,
      customer: await principalFor(ids.customer, false),
      staff_other_shop: await principalFor(ids.staffB),
      owner_other_shop: await principalFor(ids.ownerB),
      staff_own_shop: await principalFor(ids.staffA),
      owner_own_shop: await principalFor(ids.ownerA),
      owner_own_shop_no_mfa: await principalFor(ids.ownerA, false),
      staff_own_shop_inactive: await principalFor(ids.staffAInactive),
      admin_owner: await principalFor(admins.owner!),
      admin_support: await principalFor(admins.support!),
      admin_moderator: await principalFor(admins.moderator!),
      admin_finance: await principalFor(admins.finance!),
      admin_owner_no_mfa: await principalFor(admins.owner!, false),
      admin_owner_viewing: await viewingPrincipal(viewers.owner, "owner", shopA.id),
      admin_support_viewing: await viewingPrincipal(viewers.support, "support", shopA.id),
      review_account: await principalFor(REVIEW_USER_ID, false),
    },
  };
}

/** One shared world per test file (rows are uniquely named, so files never collide). */
export const world = (): Promise<World> => (worldPromise ??= buildWorld());

/** Sanity: the world really has the shape the matrix relies on. */
export async function assertWorld() {
  const w = await world();
  const [a] = await db().select({ id: shops.id }).from(shops).where(eq(shops.id, w.shopA.id));
  expect(a?.id).toBe(w.shopA.id);
}

/**
 * Declares the allow-list for one action and generates one test per role.
 * `run` receives the world and must call the real action (input targeting shop A where relevant).
 */
export function authzMatrix(
  actionName: string,
  spec: {
    allow: ReadonlyArray<Role>;
    run: (w: World) => Promise<ActionResult<unknown>>;
    /**
     * Business errors that still mean "the policy let it through": for every allowed role, or by role when only some
     * may meet one (a role left out must succeed).
     */
    allowCodes?: AllowCodes;
  },
) {
  describe(`[P0-07] authz: ${actionName}`, () => {
    for (const role of ROLES) {
      const allowed =
        role === "review_account"
          ? REVIEW_MAY.has(actionName)
          : spec.allow.includes(VIEWING_AS[role] ?? role);
      const expected = allowed ? "allow" : "deny";
      it(`${role} → ${expected}`, async () => {
        const w = await world();
        await ensureViewing(w, role);
        const result = await runAsPrincipal(w.principals[role], () => spec.run(w));
        expect(
          matrixVerdict(
            expected,
            result,
            // Allowed as a customer is: it may meet what a customer may.
            allowCodesFor(spec.allowCodes, role === "review_account" ? "customer" : role),
          ),
          JSON.stringify(result),
        ).toBeNull();
      });
    }
  });
}

/**
 * An admin page's service read behind the gate the admin pages use (any admin role), as an action-shaped result, so
 * `authzMatrix` can test it (the service then applies its own role rule, e.g. `requireOwner`).
 */
export async function adminServiceResult(
  run: (scope: AdminScope) => Promise<unknown>,
): Promise<ActionResult<unknown>> {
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
