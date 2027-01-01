import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { hotp } from "@/server/auth/totp";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { twoFactors } from "@/server/db/schema";
import { env } from "@/server/env";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { fakeEmail } from "@/server/testing/factories";
import { authzMatrix, world } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: () => undefined,
      set: () => undefined,
    }),
}));

const {
  changeStaffRoleAction,
  deactivateStaffAction,
  inviteStaffAction,
  resendInviteAction,
  revokeInviteAction,
  staffPageAction,
  stepUpForTeamAction,
  transferOwnershipAction,
  updateStaffMemberAction,
} = await import("@/features/staff/actions");
const { acceptInviteAction, holdInviteAction, startInviteAccountAction } =
  await import("@/features/staff/invite-actions");

/**
 * P2-04: the Staff page's actions are shop A's owners' only (PRODUCT §2: staff management is the owner's); staff,
 * the other shop's team, customers and every admin role are refused (an admin changes a team only through P2-12).
 * A random team row or invite id lets an allowed owner through to the scoped lookup (NOT_FOUND). The invite page's
 * actions are public by design: the invite token, held in an HttpOnly cookie, is the key, and without one every
 * caller gets the same NOT_FOUND. What an allowed call does is proven in tests/integration/staff.test.ts.
 */

const SESSION_ID = "authz-matrix-session";
const OWNER = ["owner_own_shop"] as const;
const EVERYONE = [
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
] as const;

async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: SESSION_ID } : null, fn);
}

let ownerSecret = "";

beforeAll(async () => {
  const w = await world();
  const ownerId = w.principals.owner_own_shop?.userId;
  if (!ownerId) throw new Error("no shop A owner in the matrix world");
  ownerSecret = `authz-staff-step-up-${newId()}`;
  const secret = await symmetricEncrypt({ key: env().AUTH_SECRET, data: ownerSecret });
  const [existing] = await db().select().from(twoFactors).where(eq(twoFactors.userId, ownerId));
  if (existing) {
    await db()
      .update(twoFactors)
      .set({ secret, verified: true })
      .where(eq(twoFactors.userId, ownerId));
  } else {
    await db()
      .insert(twoFactors)
      .values({ userId: ownerId, secret, backupCodes: "[]", verified: true });
  }
});

authzMatrix("staffPageAction", {
  allow: OWNER,
  run: (w) => staffPageAction({ shopId: w.shopA.id }),
});

authzMatrix("stepUpForTeamAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: async (w) => {
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    return withSession(() =>
      stepUpForTeamAction({
        shopId: w.shopA.id,
        purpose: "staff-role",
        code: hotp(Buffer.from(ownerSecret, "utf8"), Math.floor(Date.now() / 30_000)),
      }),
    );
  },
});

authzMatrix("inviteStaffAction", {
  allow: OWNER,
  run: (w) =>
    inviteStaffAction({
      shopId: w.shopA.id,
      email: fakeEmail("authz-invite"),
      role: "staff",
      perAwardLimit: 100,
      canRevealPhone: false,
    }),
});

authzMatrix("inviteStaffAction, with phone numbers", {
  // Past the role gate, the service asks for the owner's code (P5-14): the one thing still missing here.
  allow: OWNER,
  allowCodes: ["MFA_REQUIRED"],
  run: (w) =>
    withSession(() =>
      inviteStaffAction({
        shopId: w.shopA.id,
        email: fakeEmail("authz-invite-reveal"),
        role: "staff",
        perAwardLimit: 100,
        canRevealPhone: true,
      }),
    ),
});

authzMatrix("resendInviteAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => resendInviteAction({ shopId: w.shopA.id, inviteId: newId() }),
});

authzMatrix("revokeInviteAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => revokeInviteAction({ shopId: w.shopA.id, inviteId: newId() }),
});

authzMatrix("updateStaffMemberAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) =>
    updateStaffMemberAction({
      shopId: w.shopA.id,
      staffId: newId(),
      perAwardLimit: 50,
      canRevealPhone: true,
    }),
});

authzMatrix("changeStaffRoleAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) =>
    withSession(() =>
      changeStaffRoleAction({
        shopId: w.shopA.id,
        staffId: newId(),
        role: "owner",
        perAwardLimit: null,
      }),
    ),
});

authzMatrix("deactivateStaffAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => withSession(() => deactivateStaffAction({ shopId: w.shopA.id, staffId: newId() })),
});

authzMatrix("transferOwnershipAction", {
  // A random id is not an active staff member of the shop: the owner is told to choose one (VALIDATION).
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: (w) => withSession(() => transferOwnershipAction({ shopId: w.shopA.id, staffId: newId() })),
});

authzMatrix("holdInviteAction", {
  allow: EVERYONE,
  run: () => holdInviteAction({ token: "A".repeat(43) }),
});

authzMatrix("startInviteAccountAction", {
  // No invite held: every caller gets the same NOT_FOUND before anything is looked up.
  allow: EVERYONE,
  allowCodes: ["NOT_FOUND"],
  run: () => startInviteAccountAction({ name: "Probe", password: "a-long-enough-password" }),
});

authzMatrix("acceptInviteAction", {
  allow: EVERYONE,
  allowCodes: ["NOT_FOUND"],
  run: () => acceptInviteAction({}),
});
