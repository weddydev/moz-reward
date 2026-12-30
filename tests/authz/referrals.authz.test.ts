import { and, eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { joinShopAction } from "@/features/join/actions";
import { inviteCodeAction, saveReferralSettingsAction } from "@/features/referrals/actions";
import type { ShopId } from "@/lib/brand";
import { TERMS_OF_USE_VERSION } from "@/lib/consent-versions";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { REFERRAL_BONUS_INVALID, REFERRAL_CODE_PATTERN } from "@/lib/referrals";
import type { Principal } from "@/server/authz/policies";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  memberships,
  referralCodes,
  referralSettings,
  referrals,
  shops,
} from "@/server/db/schema";
import { makeMembership } from "@/server/testing/factories";
import { authzMatrix, type Role, world } from "./harness";

// Outside a request: no headers (demo mode is then the env switch alone) and an empty cookie store.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

// Refer a friend (P3-11). The invite code: any signed-in account acts on its own membership only (staff and admins can
// be customers too, PRODUCT §2); a caller who isn't a member of shop A gets NOT_FOUND, which the matrix counts as "the
// policy let it through". The referral setting: shop A's owner only; staff, owners of other shops (cross-shop),
// customers, admins and visitors are refused.
const SIGNED_IN: Role[] = [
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
];

authzMatrix("inviteCodeAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: async (w) => inviteCodeAction({ shopId: w.shopA.id }),
});

let bonus = 10;
authzMatrix("saveReferralSettingsAction", {
  allow: ["owner_own_shop"],
  run: async (w) => {
    bonus += 1; // a new value each run, so every allowed run really saves
    // The value the "tab" was opened on (QA Q4 stale check): the one saved now, so only authorisation decides.
    const [saved] = await db()
      .select({ bonusGold: referralSettings.bonusGold })
      .from(referralSettings)
      .where(eq(referralSettings.shopId, w.shopA.id));
    return saveReferralSettingsAction({
      shopId: w.shopA.id,
      bonusGold: bonus,
      baseBonusGold: saved?.bonusGold ?? null,
    });
  },
});

const userOf = (p: Principal | null): string => {
  if (!p) throw new Error("no principal");
  return p.userId;
};

const codesOf = (shopId: ShopId) =>
  db().select().from(referralCodes).where(eq(referralCodes.shopId, shopId));

it("[P3-11] inviteCodeAction gives a member their own code (the same every time); another shop, a former member or a userId in the input get nothing", async () => {
  const w = await world();
  const member = userOf(w.principals.customer);
  const membership = await makeMembership(member, w.shopA.id);
  const asMember = <T>(run: () => Promise<T>) => runAsPrincipal(w.principals.customer, run);

  const first = await asMember(() => inviteCodeAction({ shopId: w.shopA.id }));
  const again = await asMember(() => inviteCodeAction({ shopId: w.shopA.id.toUpperCase() }));
  if (!first.ok || !again.ok) throw new Error(JSON.stringify({ first, again }));
  expect(first.data.code).toMatch(new RegExp(REFERRAL_CODE_PATTERN));
  expect(again.data.code).toBe(first.data.code);
  const mine = (await codesOf(w.shopA.id)).filter((c) => c.membershipId === membership.id);
  expect(mine).toHaveLength(1);

  // Cross-shop: not a member of shop B → NOT_FOUND, and no code is created there.
  expect(await asMember(() => inviteCodeAction({ shopId: w.shopB.id }))).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  expect(await codesOf(w.shopB.id)).toEqual([]);
  // The member always comes from the session: a userId in the input is refused.
  expect(
    await runAsPrincipal(w.principals.staff_own_shop, () =>
      inviteCodeAction({ shopId: w.shopA.id, userId: member }),
    ),
  ).toMatchObject({ ok: false, error: { code: "VALIDATION" } });

  // A member who has left gets no code (theirs is kept for a rejoin, but isn't handed out while away).
  await db()
    .update(memberships)
    .set({ leftAt: new Date() })
    .where(eq(memberships.id, membership.id));
  expect(await asMember(() => inviteCodeAction({ shopId: w.shopA.id }))).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  await db().update(memberships).set({ leftAt: null }).where(eq(memberships.id, membership.id));
});

it("[P3-11] joinShopAction with an invite code attributes the friend (pending the device screen); an over-long code is refused", async () => {
  const w = await world();
  const referrer = userOf(w.principals.customer);
  const [existing] = await db()
    .select()
    .from(memberships)
    .where(and(eq(memberships.userId, referrer), eq(memberships.shopId, w.shopA.id)));
  const referrerMembership = existing ?? (await makeMembership(referrer, w.shopA.id));
  const code = await runAsPrincipal(w.principals.customer, () =>
    inviteCodeAction({ shopId: w.shopA.id }),
  );
  if (!code.ok) throw new Error(JSON.stringify(code));
  const [shop] = await db()
    .select({ code: shops.shopCode, name: shops.name, tradingName: shops.tradingName })
    .from(shops)
    .where(eq(shops.id, w.shopA.id));
  if (!shop) throw new Error("no shop");
  const join = (referralCode: string) =>
    runAsPrincipal(w.principals.owner_other_shop, () =>
      joinShopAction({
        shopCode: shop.code,
        marketingOptIn: false,
        consentVersion: MARKETING_CONSENT_VERSION,
        termsVersion: TERMS_OF_USE_VERSION,
        consentShopName: shop.tradingName ?? shop.name,
        referralCode,
        profile: {
          fullName: "Invited Friend",
          phone: "07400 123457",
          birthdayDay: null,
          birthdayMonth: null,
          over13: true as const,
        },
      }),
    );

  expect(await join("A".repeat(33))).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  const joined = await join(code.data.code.toLowerCase());
  if (!joined.ok) throw new Error(JSON.stringify(joined));
  expect(joined.data.firstJoin).toBe(true);
  const [row] = await db()
    .select()
    .from(referrals)
    .where(eq(referrals.refereeMembershipId, joined.data.membershipId));
  expect(row).toMatchObject({ referrerMembershipId: referrerMembership.id, status: "pending" });
});

it("[P3-11] saveReferralSettingsAction saves the bonus or off with one audit row per change; a bad bonus is a field error", async () => {
  const w = await world();
  // The world is shared with the matrix above: the page opens on whatever is saved now.
  const [opened] = await db()
    .select({ bonusGold: referralSettings.bonusGold })
    .from(referralSettings)
    .where(eq(referralSettings.shopId, w.shopA.id));
  const openedOn = opened?.bonusGold ?? null;
  const save = (bonusGold: number | null, baseBonusGold: number | null) =>
    runAsPrincipal(w.principals.owner_own_shop, () =>
      saveReferralSettingsAction({ shopId: w.shopA.id, bonusGold, baseBonusGold }),
    );
  expect(await save(250, openedOn)).toEqual({ ok: true, data: { bonusGold: 250 } });
  // QA Q4: a second tab still opened on the old value is refused, and the saved 250 stays.
  expect(await save(100, openedOn)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
  expect(await save(null, 250)).toEqual({ ok: true, data: { bonusGold: null } });
  const [setting] = await db()
    .select()
    .from(referralSettings)
    .where(eq(referralSettings.shopId, w.shopA.id));
  expect(setting?.bonusGold).toBeNull();
  const audits = await db()
    .select({ meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "referral_settings.save"), eq(auditLogs.entityId, w.shopA.id)));
  const metas = audits.map((a) => a.meta as { bonusGold: number | null; previous: unknown });
  expect(metas.filter((m) => m.bonusGold === 250)).toHaveLength(1);
  expect(metas).toContainEqual({ bonusGold: null, previous: 250 });
  for (const bad of [0, 1001, 2.5]) {
    const res = await save(bad, null);
    expect(res).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(!res.ok && res.error.fieldErrors).toEqual({ bonusGold: [REFERRAL_BONUS_INVALID] });
  }
  // The input schema states the bounds itself (P3-14, P3-D close security L3): a bad bonus is refused before the
  // authorisation and the transaction, so even a staff member sending one gets the field error, not FORBIDDEN.
  const staff = await runAsPrincipal(w.principals.staff_own_shop, () =>
    saveReferralSettingsAction({ shopId: w.shopA.id, bonusGold: 1001, baseBonusGold: null }),
  );
  expect(staff).toMatchObject({
    ok: false,
    error: { code: "VALIDATION", fieldErrors: { bonusGold: [REFERRAL_BONUS_INVALID] } },
  });
});
