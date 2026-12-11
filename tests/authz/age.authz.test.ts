import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { clearAgeRefusalAction, confirmAdultAction } from "@/features/age/actions";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles, users } from "@/server/db/schema";
import { readAdminAgeCheck } from "@/server/services/age";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { adminServiceResult, authzMatrix, world } from "./harness";

/**
 * P4-03 step C (plan §4, §7 authz matrix; §9 MUST 6, SHOULD 3): the 18+ confirmation is a customer account's own
 * (the marketplace's customer decision without its flag: staff and admin accounts refused; a staff member whose
 * membership ended is a customer again); reading and clearing an under-18 answer is for admin Owner and Support. The
 * allowed confirm cases send a month after this one (`invalid`: VALIDATION, nothing stored); the allowed clear and
 * read cases name a random account (NOT_FOUND / nothing to show). What allowed calls do:
 * tests/integration/age-confirm.test.ts.
 */
const CONFIRMERS = ["customer", "staff_own_shop_inactive"] as const;
const ACTORS = ["admin_owner", "admin_support"] as const;
const FUTURE = { year: new Date().getUTCFullYear() + 1, month: 1 };

beforeAll(async () => {
  // The definer answers `forbidden` for an account with no customer profile: give the matrix's confirmers one.
  const w = await world();
  for (const role of CONFIRMERS) {
    const userId = w.principals[role]?.userId;
    if (!userId) throw new Error(`no ${role} in the matrix world`);
    const [has] = await db()
      .select({ id: customerProfiles.userId })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, userId));
    if (!has) await makeCustomerProfile(userId);
  }
});

authzMatrix("confirmAdultAction", {
  allow: CONFIRMERS,
  allowCodes: ["VALIDATION"],
  run: () => confirmAdultAction(FUTURE),
});

authzMatrix("clearAgeRefusalAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => clearAgeRefusalAction({ userId: newId(), reason: "entered_wrong_date" }),
});

authzMatrix("service readAdminAgeCheck (customer page)", {
  allow: ACTORS,
  run: () => adminServiceResult((scope) => readAdminAgeCheck(scope, newId())),
});

it("[P4-03] confirm acts on the caller's own profile only: another account's id is refused by the schema", async () => {
  const w = await world();
  const victim = await makeUser();
  await makeCustomerProfile(victim.id);
  const result = await runAsPrincipal(w.principals.customer, () =>
    confirmAdultAction({ ...FUTURE, year: 1990, userId: victim.id }),
  );
  expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  const [p] = await db()
    .select({ adult: customerProfiles.isAdultConfirmed })
    .from(customerProfiles)
    .where(eq(customerProfiles.userId, victim.id));
  expect(p?.adult).toBe(false);
});

it("[P4-03] an admin-blocked customer can't confirm (FORBIDDEN from the definer), and nothing is stored", async () => {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, u.id));
  const p = await loadPrincipal({ userId: u.id, mfaVerified: false, sessionCreatedAt: new Date() });
  const result = await runAsPrincipal(p, () => confirmAdultAction({ year: 1990, month: 5 }));
  expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  const [row] = await db()
    .select({ adult: customerProfiles.isAdultConfirmed })
    .from(customerProfiles)
    .where(eq(customerProfiles.userId, u.id));
  expect(row?.adult).toBe(false);
});
