import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recapRunMonth } from "@/lib/recap";
import { getAuth } from "@/server/auth/auth";
import { systemScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  DEMO_ACCOUNTS,
  DEMO_FRIENDS,
  DEMO_SHOPS,
  type DemoSeedConfig,
  demoCredentials,
  privilegedWithoutTotp,
  resetDemo,
  runDemoSeed,
  totpCode,
} from "@/server/db/demo-seed";
import {
  accounts,
  customerProfiles,
  fraudFlags,
  memberships,
  monthlyRecaps,
  referralSettings,
  referrals,
  sessions,
  shopStaff,
  shops,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { weeklyEmailShopsPage } from "@/server/repos/weekly-owner-emails";
import { openField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { purposeKey } from "@/server/security/keys";
import { checkDemoSignIn } from "../../scripts/demo-signin-check";
import { cookieHeaderFrom } from "../fixtures/auth";
import { makeShop, makeStaff, makeUser } from "../fixtures/factories";

const ORIGIN = "http://localhost:3000";
const EMAIL_BASE = "demo@mozrewards.test";
const cfg = (): DemoSeedConfig => ({
  key: purposeKey("demo-seed"),
  emailBase: EMAIL_BASE,
  authSecret: env().AUTH_SECRET,
});
/** The seed runs as moz_worker (SECURITY §3), exactly like `pnpm db:seed`. */
const seed = () => runDemoSeed(dbAs("system"), cfg());
const creds = () => demoCredentials(purposeKey("demo-seed"), EMAIL_BASE);
const cred = (key: string) => {
  const found = creds().find((c) => c.key === key);
  if (!found) throw new Error(`no demo account ${key}`);
  return found;
};

const TABLES = [
  "users",
  "accounts",
  "two_factors",
  "customer_profiles",
  "shops",
  "shop_staff",
  "admin_members",
  "memberships",
  "loyalty_programs",
  "referral_settings",
  "referrals",
  "monthly_recaps",
] as const;

async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of TABLES) {
    const [row] = (await db().execute(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`,
    )) as unknown as { n: number }[];
    out[table] = row?.n ?? -1;
  }
  return out;
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  getAuth().handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
/** A session cookie with a value (the two-factor challenge clears the cookie: `session_token=; Max-Age=0`). */
const hasSession = (res: Response): boolean =>
  res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c) && !/max-age=0/i.test(c));

describe("[P0-16] demo seed is idempotent and consistent", () => {
  it("creates the five shops and one account per role; a second run inserts nothing and counts stay identical", async () => {
    await resetDemo(dbAs("system"));
    const first = await seed();
    expect(first).toEqual({
      users: 7,
      shops: 5,
      staff: 2,
      admins: 4,
      memberships: 5,
      programmes: 3,
      referrals: 2,
      recaps: 1,
    });
    const after1 = await counts();
    // P3-11: the two invited friends add a user, profile and Brew & Bloom membership each (no credential).
    expect(after1).toMatchObject({
      users: 9,
      accounts: 6,
      two_factors: 6,
      customer_profiles: 3,
      shops: 5,
      shop_staff: 2,
      admin_members: 4,
      memberships: 7,
      loyalty_programs: 3,
      referral_settings: 1,
      referrals: 2,
      monthly_recaps: 1,
    });
    expect(await seed()).toEqual({
      users: 0,
      shops: 0,
      staff: 0,
      admins: 0,
      memberships: 0,
      programmes: 0,
      referrals: 0,
      recaps: 0,
    });
    expect(await counts()).toEqual(after1);
  });

  it("[P1-04] the demo customer's profile is complete like one made by a join: sealed UK mobile, 13+ declared (P1-A CR-M2)", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const customer = DEMO_ACCOUNTS.find((a) => a.key === "customer");
    const [row] = await db()
      .select()
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, customer?.id ?? ""));
    expect(row?.ageDeclaredAt).toBeInstanceOf(Date);
    expect(row?.phoneEnc && row.phoneKeyId).toBeTruthy();
    const phone = openField(
      fieldKeyring(),
      { keyId: row?.phoneKeyId ?? "", ciphertext: row?.phoneEnc ?? "" },
      profilePhoneContext(customer?.id ?? ""),
    );
    // Ofcom's drama range: never a real person's number.
    expect(phone).toMatch(/^\+447700900\d{3}$/);
    expect(row?.phoneHash).toBe(phoneBlindIndex(phone));
  });

  it("a re-run keeps what someone changed (shop name), --reset restores it with the same ids and codes", async () => {
    await seed();
    const brew = DEMO_SHOPS[0];
    await db().update(shops).set({ name: "Renamed by a demo" }).where(eq(shops.id, brew.id));
    await seed();
    const [kept] = await db().select().from(shops).where(eq(shops.id, brew.id));
    expect(kept?.name).toBe("Renamed by a demo");

    const before = await counts();
    await resetDemo(dbAs("system"));
    await seed();
    expect(await counts()).toEqual(before);
    const [restored] = await db().select().from(shops).where(eq(shops.id, brew.id));
    expect(restored).toMatchObject({ name: brew.name, shopCode: brew.shopCode, status: "active" });
    expect(restored?.location?.lat).toBeCloseTo(brew.location.lat, 4);
  });

  it("--reset removes only demo rows: other shops, users and their sessions survive", async () => {
    await seed();
    const other = await makeUser();
    const otherShop = await makeShop();
    const removed = await resetDemo(dbAs("system"));
    expect(removed).toEqual({ users: 9, shops: 5 });
    expect(await db().select().from(users).where(eq(users.id, other.id))).toHaveLength(1);
    expect(await db().select().from(shops).where(eq(shops.id, otherShop.id))).toHaveLength(1);
    expect(
      await db()
        .select()
        .from(users)
        .where(
          inArray(
            users.id,
            DEMO_ACCOUNTS.map((a) => a.id),
          ),
        ),
    ).toHaveLength(0);
    await seed();
  });

  it("[P2-12] C-99: --reset removes each demo shop's files before its rows; a storage failure keeps every row", async () => {
    await seed();
    const seen: string[] = [];
    const shopsLeft = async () =>
      (
        await db()
          .select({ id: shops.id })
          .from(shops)
          .where(
            inArray(
              shops.id,
              DEMO_SHOPS.map((s) => s.id),
            ),
          )
      ).length;
    await expect(
      resetDemo(dbAs("system"), async (shopId) => {
        seen.push(shopId);
        if (seen.length === 2) throw new Error("storage down");
        return 0;
      }),
    ).rejects.toThrow("storage down");
    expect(await shopsLeft()).toBe(DEMO_SHOPS.length);
    seen.length = 0;
    await resetDemo(dbAs("system"), async (shopId) => {
      // Files go first: the shop's rows are all still there when its files are removed.
      expect(
        await db()
          .select()
          .from(shops)
          .where(eq(shops.id, shopId as never)),
      ).toHaveLength(1);
      seen.push(shopId);
      return 0;
    });
    expect(seen.sort()).toEqual(DEMO_SHOPS.map((s) => s.id).sort());
    expect(await shopsLeft()).toBe(0);
    await seed();
  });

  it("a demo email already used by a different account stops the seed loudly, changing nothing", async () => {
    await resetDemo(dbAs("system"));
    const clash = await makeUser({ email: cred("owner").email });
    const before = await counts();
    await expect(seed()).rejects.toThrow();
    expect(await counts()).toEqual(before);
    await db().delete(users).where(eq(users.id, clash.id));
    await seed();
  });
});

describe("[P0-16] demo staff and admins are pre-enrolled with TOTP (C-07, audit SEC-2)", () => {
  it("every seeded staff/admin account has two-step verification on; the check finds an account without it", async () => {
    await seed();
    // P2-04: any password account counts now, and other files' test users share this database: look at the demo
    // accounts and the one made here only.
    const demo = new Set(creds().map((c) => c.email));
    const flagged = async () =>
      (await privilegedWithoutTotp(dbAs("system"))).filter((e) => demo.has(e) || e === bare.email);
    const bare = await makeUser();
    expect((await privilegedWithoutTotp(dbAs("system"))).filter((e) => demo.has(e))).toEqual([]);
    await makeStaff(DEMO_SHOPS[0].id, bare.id, "staff");
    expect(await flagged()).toEqual([bare.email]);
    await db().delete(users).where(eq(users.id, bare.id));
  });

  it.each(["staff", "owner", "admin-owner", "admin-support", "admin-moderator", "admin-finance"])(
    "%s: the password alone gives no session and cannot enrol or replace the authenticator",
    async (key) => {
      await seed();
      const { email, password } = cred(key);
      const challenge = await post("/sign-in/email", { email, password });
      expect(challenge.status).toBe(200);
      expect(
        ((await challenge.clone().json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect,
      ).toBe(true);
      expect(hasSession(challenge), challenge.headers.getSetCookie().join(" | ")).toBe(false);
      const cookie = cookieHeaderFrom(challenge).get("cookie") ?? "";
      const enrol = await post("/two-factor/enable", { password }, { cookie });
      expect(enrol.status).toBe(401);
      const [user] = await db().select().from(users).where(eq(users.email, email));
      expect(user?.twoFactorEnabled).toBe(true);
      expect(
        await db()
          .select()
          .from(sessions)
          .where(eq(sessions.userId, user?.id ?? "")),
      ).toEqual([]);
    },
  );

  it("[P0-15] demo-signin-check (run on staging by moz-deploy, C-38) passes against the real auth handler and leaves no session", async () => {
    await seed();
    const { email, password } = cred("owner");
    const results = await checkDemoSignIn(
      (path, body, cookie) => post(path, body, cookie ? { cookie } : {}),
      { email, password: password ?? "" },
    );
    expect(results.map((r) => [r.ok, r.detail])).toEqual([
      [true, "status 200"],
      [true, "status 401"],
    ]);
    const [user] = await db().select().from(users).where(eq(users.email, email));
    expect(
      await db()
        .select()
        .from(sessions)
        .where(eq(sessions.userId, user?.id ?? "")),
    ).toEqual([]);
  });

  it("the derived password + the derived TOTP code sign the owner in with an MFA-verified session", async () => {
    await seed();
    const { email, password, totpSecret } = cred("owner");
    const challenge = await post("/sign-in/email", { email, password });
    const cookie = cookieHeaderFrom(challenge).get("cookie") ?? "";
    const verified = await post(
      "/two-factor/verify-totp",
      { code: totpCode(totpSecret ?? "") },
      { cookie },
    );
    expect(verified.status).toBe(200);
    expect(hasSession(verified)).toBe(true);
    const [user] = await db().select().from(users).where(eq(users.email, email));
    const rows = await db()
      .select()
      .from(sessions)
      .where(eq(sessions.userId, user?.id ?? ""));
    expect(rows.map((r) => r.mfaVerified)).toEqual([true]);
  });

  it("a wrong password is refused, and the customer account has no password to try", async () => {
    await seed();
    const wrong = await post("/sign-in/email", {
      email: cred("owner").email,
      password: "not-the-demo-password",
    });
    expect(wrong.status).toBe(401);
    const customer = await post("/sign-in/email", {
      email: cred("customer").email,
      password: "any-password-at-all",
    });
    expect(customer.status).toBe(401);
    expect(hasSession(customer)).toBe(false);
  });
});

describe("[P3-11] demo seed: the referral cases", () => {
  it("referrals on at Brew & Bloom; the customer invited Ria (screened, eligible) and Sam (same device, rejected and flagged)", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const brew = DEMO_SHOPS[0].id;
    const [setting] = await db()
      .select()
      .from(referralSettings)
      .where(eq(referralSettings.shopId, brew));
    expect(setting?.bonusGold).toBe(50);
    const customer = DEMO_ACCOUNTS.find((a) => a.key === "customer");
    const [referrer] = await db()
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, customer?.id ?? ""),
          eq(memberships.shopId, brew),
          isNull(memberships.leftAt),
        ),
      );
    const rows = await db()
      .select()
      .from(referrals)
      .where(
        inArray(
          referrals.id,
          DEMO_FRIENDS.map((f) => f.referralId),
        ),
      )
      .orderBy(referrals.id);
    expect(rows.map((r) => [r.status, r.rejectReason, r.referrerMembershipId, r.shopId])).toEqual([
      ["eligible", null, referrer?.id, brew],
      ["rejected", "same_device", referrer?.id, brew],
    ]);
    const flags = await db()
      .select({ rule: fraudFlags.rule, entity: fraudFlags.entity })
      .from(fraudFlags)
      .where(eq(fraudFlags.entityId, DEMO_FRIENDS[1].referralId));
    expect(flags).toEqual([{ rule: "referral_same_device", entity: "referral" }]);
    // Seed-only people: no credential to sign in with.
    expect(
      await db()
        .select()
        .from(accounts)
        .where(
          inArray(
            accounts.userId,
            DEMO_FRIENDS.map((f) => f.id),
          ),
        ),
    ).toEqual([]);
  });

  it("an owner's change to the bonus survives a re-run; --reset clears the referrals through the cascade and re-seeds the same ids", async () => {
    await seed();
    const brew = DEMO_SHOPS[0].id;
    await db()
      .update(referralSettings)
      .set({ bonusGold: null })
      .where(eq(referralSettings.shopId, brew));
    await seed();
    const [kept] = await db()
      .select()
      .from(referralSettings)
      .where(eq(referralSettings.shopId, brew));
    expect(kept?.bonusGold).toBeNull();

    // The retention guard stops the worker deleting a recent referral itself; a shop or user cascade isn't the worker.
    expect(await resetDemo(dbAs("system"))).toEqual({ users: 9, shops: 5 });
    expect(
      await db()
        .select()
        .from(referrals)
        .where(
          inArray(
            referrals.id,
            DEMO_FRIENDS.map((f) => f.referralId),
          ),
        ),
    ).toEqual([]);
    expect((await seed()).referrals).toBe(2);
    const [restored] = await db()
      .select()
      .from(referralSettings)
      .where(eq(referralSettings.shopId, brew));
    expect(restored?.bonusGold).toBe(50);
    // The kept flag still names the re-seeded rejected referral (one row, same id).
    expect(
      await db()
        .select({ id: fraudFlags.id })
        .from(fraudFlags)
        .where(eq(fraudFlags.entityId, DEMO_FRIENDS[1].referralId)),
    ).toHaveLength(1);
  });
});

describe("[P3-12] demo seed: a recap on Me and a shop with the weekly email on", () => {
  it("the customer has last UK month's recap (favourite Brew & Bloom); --reset clears it through the cascade and re-seeds it", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const customer = DEMO_ACCOUNTS.find((a) => a.key === "customer");
    const recapsOf = () =>
      db()
        .select({
          month: monthlyRecaps.month,
          visits: monthlyRecaps.visits,
          gold: monthlyRecaps.gold,
          ingots: monthlyRecaps.ingots,
          shop: monthlyRecaps.favouriteShopId,
          name: monthlyRecaps.favouriteShopName,
        })
        .from(monthlyRecaps)
        .where(eq(monthlyRecaps.userId, customer?.id ?? ""));
    const month = recapRunMonth(new Date());
    // P3-D close M2: the recap reconciles with the demo ledger (visits = last month's earn rows, gold = their sum, no
    // ingot unlocked), so Me's recap never contradicts the customer's own history.
    const ledgerOfLastMonth = async () => {
      const [r] = [
        ...(await db().execute<{ visits: number; gold: number; ingots: number }>(sql`
          SELECT count(*) FILTER (WHERE l.type = 'earn')::int AS visits,
                 coalesce(sum(l.points) FILTER (WHERE l.type IN ('earn', 'bonus_streak', 'bonus_referral', 'bonus_game', 'reversal')), 0)::int AS gold,
                 (SELECT count(*)::int FROM rewards r JOIN memberships m2 ON m2.id = r.membership_id
                   WHERE m2.user_id = ${customer?.id ?? ""}::uuid AND m2.shop_id = ${DEMO_SHOPS[0].id}::uuid
                     AND r.kind = 'main' AND r.unlocked_at >= ${month.from.toISOString()}::timestamptz
                     AND r.unlocked_at < ${month.to.toISOString()}::timestamptz) AS ingots
            FROM ledger_entries l JOIN memberships m ON m.id = l.membership_id
           WHERE m.user_id = ${customer?.id ?? ""}::uuid AND m.shop_id = ${DEMO_SHOPS[0].id}::uuid
             AND l.created_at >= ${month.from.toISOString()}::timestamptz
             AND l.created_at < ${month.to.toISOString()}::timestamptz`)),
      ];
      return r;
    };
    const fromLedger = await ledgerOfLastMonth();
    expect(fromLedger?.visits).toBeGreaterThan(0);
    const expected = [
      {
        month: month.month,
        visits: fromLedger?.visits,
        gold: fromLedger?.gold,
        ingots: fromLedger?.ingots,
        shop: DEMO_SHOPS[0].id,
        name: DEMO_SHOPS[0].name,
      },
    ];
    expect(await recapsOf()).toEqual(expected);
    expect((await seed()).recaps).toBe(0);
    // The retention guard stops the worker deleting a recent recap itself; the profile cascade isn't the worker.
    expect(await resetDemo(dbAs("system"))).toEqual({ users: 9, shops: 5 });
    expect(await recapsOf()).toEqual([]);
    expect((await seed()).recaps).toBe(1);
    expect(await recapsOf()).toEqual(expected);
  });

  it("(C-131) every demo shop has the weekly email on and is picked by the Monday fan-out; Brew & Bloom has its live owner", async () => {
    await seed();
    const ids = DEMO_SHOPS.map((s) => s.id);
    const page = await weeklyEmailShopsPage(systemScope("demo seed test"), {
      after: null,
      limit: 50,
      shopIds: ids,
    });
    expect(page.ids.toSorted()).toEqual([...ids].toSorted());
    const owner = DEMO_ACCOUNTS.find((a) => a.key === "owner");
    const [row] = await db()
      .select({ role: shopStaff.role, active: shopStaff.active })
      .from(shopStaff)
      .where(and(eq(shopStaff.shopId, DEMO_SHOPS[0].id), eq(shopStaff.userId, owner?.id ?? "")));
    expect(row).toEqual({ role: "owner", active: true });
  });
});
