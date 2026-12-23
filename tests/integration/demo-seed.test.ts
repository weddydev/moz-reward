import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseFlagEvidence } from "@/lib/fraud/details";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { boardWeek } from "@/lib/game/board";
import { listingInput } from "@/lib/marketplace/listing";
import { recapRunMonth } from "@/lib/recap";
import { validatePlaceId } from "@/lib/shop-settings";
import { londonDate } from "@/lib/time";
import { incomingKeyOf, listingPublicPrefixOf, variantPrefixOf } from "@/lib/uploads";
import { getAuth } from "@/server/auth/auth";
import {
  customerScopeForDemoSeed,
  mintCustomerScope,
  moderatorScopeForDemoSeed,
  ownerScopeForDemoSeed,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { DEMO_MEMBERS, DEMO_OFFER_TITLES } from "@/server/db/demo-engagement";
import { DEMO_FRAUD_FLAGS } from "@/server/db/demo-fraud";
import { DEMO_LISTINGS } from "@/server/db/demo-market";
import { readPhotoSources } from "@/server/db/demo-photo-sources";
import {
  DemoPhotoRaced,
  type PhotoJobRunner,
  photoSkipped,
  removeListingPhotoFiles,
  uploadListingPhotos,
} from "@/server/db/demo-photos";
import {
  DEMO_ACCOUNTS,
  DEMO_FRIENDS,
  DEMO_SELLERS,
  DEMO_SOCIAL_LINKS,
  DEMO_SHOPS,
  DemoListingsHeld,
  type DemoSeedConfig,
  demoCredentials,
  privilegedWithoutTotp,
  resetDemo,
  runDemoSeed,
  totpCode,
} from "@/server/db/demo-seed";
import {
  accounts,
  announcements,
  auditLogs,
  customerProfiles,
  feedback,
  featureFlags,
  feedbackReplies,
  fraudFlags,
  gameProfiles,
  gameSessions,
  listingPhotos,
  listings,
  loyaltyPrograms,
  marketingConsents,
  memberships,
  moderationAppeals,
  moderationItems,
  moderationReports,
  monthlyRecaps,
  nfcTagBatches,
  notifications,
  offers,
  outbox,
  privateOfferTargets,
  referralSettings,
  referrals,
  sessions,
  shopNotices,
  shopStaff,
  shops,
  suggestions,
  uploads,
  userBlocks,
  users,
} from "@/server/db/schema";
import { DEMO_CUSTOMER_ID, DEMO_PLAYER_IDS, DEMO_SELLER_IDS } from "@/server/demo-ids";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { privateStorage, storage } from "@/server/integrations/storage";
import { runImageJob, syncListingPhotos } from "@/server/jobs/images-job";
import type { ImageJobResult } from "@/server/jobs/images-pipeline";
import { withScope } from "@/server/repos/_base";
import { readOwnListingForEdit } from "@/server/repos/listings";
import { weeklyEmailShopsPage } from "@/server/repos/weekly-owner-emails";
import { openField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { purposeKey } from "@/server/security/keys";
import { limit, limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { reserveUploadQuota, UPLOAD_QUOTA } from "@/server/security/upload-quota";
import { confirmAdult } from "@/server/services/age";
import { loadMyListings } from "@/server/services/listing-own";
import { createListing, editListing } from "@/server/services/listings";
import { readQueueCounts } from "@/server/services/moderation-queue";
import { OFFER_PUBLISHES_PER_DAY } from "@/server/services/offers";
import { issueListingUpload, submitUpload } from "@/server/services/uploads";
import { checkDemoSignIn } from "../../scripts/demo-signin-check";
import { cookieHeaderFrom } from "../fixtures/auth";
import { makeShop, makeStaff, makeUser } from "../fixtures/factories";
import { scanKeys } from "../support/redis-keys";
import { ensureBucket } from "../support/storage";

const ORIGIN = "http://localhost:3000";
const EMAIL_BASE = "demo@mozrewards.test";
const cfg = (): DemoSeedConfig => ({
  key: purposeKey("demo-seed"),
  emailBase: EMAIL_BASE,
  authSecret: env().AUTH_SECRET,
  // P4-10 D1: the board's plays wait real game time; only its own tests play it (`seedWithBoard`).
  board: false,
  // P4-10 D2: the listing photos go through the image job; only their own tests put them (`seedWithPhotos`).
  listingPhotos: false,
});
/** The seed runs as moz_worker (SECURITY §3), exactly like `pnpm db:seed`. */
const seed = () => runDemoSeed(dbAs("system"), cfg());
const seedWithBoard = () => runDemoSeed(dbAs("system"), { ...cfg(), board: true });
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
  // P3-14: the engagement data Demo 4 and the phase gate show.
  "feedback",
  "feedback_replies",
  "suggestions",
  "announcements",
  "shop_notices",
  "notifications",
  // P3-14 step B2: Brew & Bloom's offers, its four banners and the private offer's target.
  "offers",
  "uploads",
  "private_offer_targets",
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

// Most tests here seed and reset the whole demo several times: 3–6 s alone, 7–15 s beside the other integration
// workers on a loaded laptop, over the project's 15 s limit (KI-368). Tests with their own limit keep it.
vi.setConfig({ testTimeout: 60_000 });

describe("[P0-16] demo seed is idempotent and consistent", () => {
  it("creates the five shops and one account per role; a second run inserts nothing and counts stay identical", async () => {
    await resetDemo(dbAs("system"));
    // P4-10 D1: the Market's sellers outlive a reset (DECISIONS 13 Dec "P4-10 D1 reset"); its own tests count them.
    const { sellers: _sellers, market: _market, ...first } = await seed();
    expect(first).toEqual({
      users: 7,
      shops: 5,
      staff: 2,
      admins: 4,
      memberships: 5,
      programmes: 3,
      referrals: 2,
      recaps: 1,
      members: 6,
      feedback: 5,
      suggestions: 2,
      announcements: 1,
      offers: 7,
      offersSkipped: 0,
    });
    const after1 = await counts();
    // P3-11: the two invited friends add a user, profile and Brew & Bloom membership each (no credential); P3-14 the
    // six Brew & Bloom regulars the same; P4-10 D1 the four Market sellers a user and profile each (no membership).
    expect(after1).toMatchObject({
      users: 19,
      accounts: 6,
      two_factors: 6,
      customer_profiles: 13,
      shops: 5,
      shop_staff: 2,
      admin_members: 4,
      memberships: 13,
      loyalty_programs: 3,
      referral_settings: 1,
      referrals: 2,
      monthly_recaps: 1,
      feedback: 5,
      feedback_replies: 1,
      suggestions: 2,
      announcements: 1,
      shop_notices: 1,
      // P4-10 D1: the demo customer's two report acknowledgements.
      notifications: 6,
      offers: 7,
      uploads: 4,
      private_offer_targets: 1,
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
      members: 0,
      feedback: 0,
      suggestions: 0,
      announcements: 0,
      offers: 0,
      offersSkipped: 0,
      sellers: 0,
      market: {
        listings: 0,
        listingsSkipped: 0,
        approved: 0,
        reports: 0,
        removed: 0,
        appeals: 0,
        blocks: 0,
        scores: 0,
        photos: 0,
        photosSkipped: 0,
      },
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
    expect(removed).toEqual({ users: 15, shops: 5 });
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

  it("[P5-14] --reset still works minutes after demo people asked for password links: the 30-day guard lets them go", async () => {
    await seed();
    await db().execute(sql`
      INSERT INTO password_resets (id, user_id, channel)
      SELECT gen_random_uuid(), u.id, 'self' FROM users u
       WHERE u.id IN ${DEMO_ACCOUNTS.map((a) => a.id)}`);
    await resetDemo(dbAs("system"));
    const [left] = await db().execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM password_resets WHERE user_id IN ${DEMO_ACCOUNTS.map((a) => a.id)}`);
    expect(left?.n).toBe(0);
    await seed();
  });

  it("[P0-16] --reset still works after a demo admin made NFC tag batches (one generating, one ready): they stay, with no producer", async () => {
    // fix-seed-reset (13 Dec, staging): `moz-seed-reset` failed at "delete from users" (nfc_tag_batches_guard).
    await seed();
    const adminIds = DEMO_ACCOUNTS.filter((a) => "admin" in a).map((a) => a.id);
    const otherShop = await makeShop();
    const readyId = crypto.randomUUID();
    const [generating] = await db()
      .insert(nfcTagBatches)
      .values({ shopIds: [otherShop.id], tagsPerShop: 1, createdBy: adminIds[0] })
      .returning({ id: nfcTagBatches.id });
    await db()
      .insert(nfcTagBatches)
      .values({
        id: readyId,
        shopIds: [otherShop.id],
        tagsPerShop: 1,
        createdBy: adminIds[1],
        status: "ready",
        sheetKey: `tag-sheets/${readyId}.pdf`,
        readyAt: new Date(),
      });
    expect(await resetDemo(dbAs("system"))).toEqual({ users: 15, shops: 5 });
    const left = await db()
      .select({ id: nfcTagBatches.id, createdBy: nfcTagBatches.createdBy })
      .from(nfcTagBatches)
      .where(inArray(nfcTagBatches.id, [generating?.id ?? "", readyId]));
    expect(left).toHaveLength(2);
    expect(left.every((b) => b.createdBy === null)).toBe(true);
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
    expect(await resetDemo(dbAs("system"))).toEqual({ users: 15, shops: 5 });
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
    expect(await resetDemo(dbAs("system"))).toEqual({ users: 15, shops: 5 });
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

describe("[P3-14] demo seed: everything Demo 4 and the phase gate show", () => {
  const brew = DEMO_SHOPS[0];
  const customerId = DEMO_ACCOUNTS.find((a) => a.key === "customer")?.id ?? "";
  const DAY = 24 * 60 * 60 * 1000;

  it("no suggestion goes to a member within 14 days of their feedback (COMPLIANCE §1: nothing triggered by feedback)", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const reached = (await db().select({ m: suggestions.membershipId }).from(suggestions)).map(
      (r) => r.m,
    );
    expect(reached.length).toBeGreaterThan(0);
    const recentFeedback = await db()
      .select({ m: feedback.membershipId })
      .from(feedback)
      .where(sql`${feedback.createdAt} > now() - interval '14 days'`);
    expect(recentFeedback.length).toBeGreaterThan(0);
    for (const { m } of recentFeedback) expect(reached).not.toContain(m);
  });

  it("feedback at Brew & Bloom at every star rating from five different members, one with the shop's reply", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const rows = await db()
      .select({ stars: feedback.stars, m: feedback.membershipId, id: feedback.id })
      .from(feedback)
      .where(eq(feedback.shopId, brew.id));
    expect(rows.map((r) => r.stars).toSorted()).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(rows.map((r) => r.m)).size).toBe(5);
    const replies = await db()
      .select()
      .from(feedbackReplies)
      .where(eq(feedbackReplies.shopId, brew.id));
    expect(replies).toHaveLength(1);
    expect(rows.map((r) => r.id)).toContain(replies[0]?.feedbackId);
  });

  it("members opted in, opted out, not asked and muted; every answer has its consent record (PECR)", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const ids = [customerId, ...DEMO_MEMBERS.map((m) => m.id)];
    const rows = await db()
      .select({
        id: memberships.id,
        optIn: memberships.marketingOptIn,
        muted: memberships.muted,
      })
      .from(memberships)
      .where(and(eq(memberships.shopId, brew.id), inArray(memberships.userId, ids)));
    expect(rows).toHaveLength(ids.length);
    expect(rows.some((r) => r.optIn === true && !r.muted)).toBe(true);
    expect(rows.some((r) => r.optIn === true && r.muted)).toBe(true);
    expect(rows.some((r) => r.optIn === false)).toBe(true);
    expect(rows.some((r) => r.optIn === null)).toBe(true);
    for (const r of rows.filter((x) => x.optIn !== null)) {
      const [latest] = await db()
        .select({ optedIn: marketingConsents.optedIn, source: marketingConsents.source })
        .from(marketingConsents)
        .where(eq(marketingConsents.membershipId, r.id))
        .orderBy(desc(marketingConsents.createdAt));
      expect(latest).toEqual({ optedIn: r.optIn, source: "join" });
    }
    // One regular is under 18 (the 18+ offer and adults-only announcements leave them out).
    const adults = await db()
      .select({ adult: customerProfiles.isAdultConfirmed })
      .from(customerProfiles)
      .where(inArray(customerProfiles.userId, ids));
    expect(adults.some((a) => !a.adult)).toBe(true);
  });

  it("the suggestions inbox has an open birthday treat for the customer and an open win-back; happy hours are set", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const rows = await db()
      .select({
        kind: suggestions.kind,
        status: suggestions.status,
        cycle: suggestions.cycle,
        userId: memberships.userId,
        lastVisitAt: memberships.lastVisitAt,
      })
      .from(suggestions)
      .innerJoin(memberships, eq(memberships.id, suggestions.membershipId))
      .where(eq(suggestions.shopId, brew.id))
      .orderBy(suggestions.kind);
    expect(rows.map((r) => [r.kind, r.status])).toEqual([
      ["birthday", "open"],
      ["winback", "open"],
    ]);
    // The birthday is the customer's own, within the 7 days a run drafts ahead.
    const [profile] = await db()
      .select({ day: customerProfiles.birthdayDay, month: customerProfiles.birthdayMonth })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, customerId));
    const [birthday, winback] = rows;
    expect(birthday?.userId).toBe(customerId);
    const [, m, d] = (birthday?.cycle ?? "").split("-").map(Number);
    expect([d, m]).toEqual([profile?.day, profile?.month]);
    const ahead = (Date.parse(birthday?.cycle ?? "") - Date.now()) / DAY;
    expect(ahead).toBeGreaterThan(0);
    expect(ahead).toBeLessThanOrEqual(7);
    // The win-back member's last visit is past the default 60-day threshold.
    expect(Date.now() - (winback?.lastVisitAt?.getTime() ?? Date.now())).toBeGreaterThan(60 * DAY);

    const [programme] = await db()
      .select({ happyHours: loyaltyPrograms.happyHours })
      .from(loyaltyPrograms)
      .where(eq(loyaltyPrograms.shopId, brew.id));
    expect(programme?.happyHours.paused).toBe(false);
    // No start notice from the seed: it would spend the shop's notice slots before the demo.
    expect(programme?.happyHours.notify).toBe(false);
    expect(programme?.happyHours.windows.length).toBeGreaterThan(0);
  });

  it("a sent announcement reached the opted-in, unmuted members' inboxes only, never by email", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const [a] = await db().select().from(announcements).where(eq(announcements.shopId, brew.id));
    expect(a?.status).toBe("sent");
    const [notice] = await db()
      .select()
      .from(shopNotices)
      .where(eq(shopNotices.refId, a?.id ?? ""));
    expect(notice?.kind).toBe("announcement");
    const inbox = await db()
      .select({ userId: notifications.userId, category: notifications.category })
      .from(notifications)
      .where(and(eq(notifications.type, "announcement"), eq(notifications.shopId, brew.id)));
    expect(inbox).toHaveLength(a?.recipientCount ?? -1);
    expect(new Set(inbox.map((n) => n.category))).toEqual(new Set(["marketing"]));
    const eligible = await db()
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(
        and(
          eq(memberships.shopId, brew.id),
          eq(memberships.marketingOptIn, true),
          eq(memberships.muted, false),
          sql`${memberships.joinedAt} <= ${a?.sendAt.toISOString() ?? ""}::timestamptz`,
        ),
      );
    expect(inbox.map((n) => n.userId).toSorted()).toEqual(eligible.map((e) => e.userId).toSorted());
    expect(inbox.map((n) => n.userId)).toContain(customerId);
    expect(
      await db().select({ id: outbox.id }).from(outbox).where(eq(outbox.queue, "email")),
    ).toEqual([]);
  });

  it("(Q7) the customer joined each shop weeks or months before the seed (Brew & Bloom before the recap month), before any of their gold; Brew & Bloom has a Google place id", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const rows = await db()
      .select({ id: memberships.id, shopId: memberships.shopId, joinedAt: memberships.joinedAt })
      .from(memberships)
      .where(eq(memberships.userId, customerId));
    expect(rows).toHaveLength(DEMO_SHOPS.length);
    const lastMonth = recapRunMonth(new Date());
    for (const r of rows) {
      expect(Date.now() - r.joinedAt.getTime()).toBeGreaterThan(30 * DAY);
      if (r.shopId === brew.id) expect(r.joinedAt.getTime()).toBeLessThan(lastMonth.from.getTime());
      const [first] = [
        ...(await db().execute<{ at: Date | null }>(
          sql`SELECT min(created_at) AS at FROM ledger_entries WHERE membership_id = ${r.id}::uuid`,
        )),
      ];
      if (first?.at) expect(r.joinedAt.getTime()).toBeLessThan(new Date(first.at).getTime());
    }
    const [shop] = await db()
      .select({ placeId: shops.googlePlaceId })
      .from(shops)
      .where(eq(shops.id, brew.id));
    expect(validatePlaceId(shop?.placeId ?? "")).toEqual({ ok: true, value: shop?.placeId });
    expect(shop?.placeId).not.toBeNull();
  });

  it("(fix 11 Dec) every demo shop has its own Google place id, so 'Post on Google' shows on each", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const rows = await db()
      .select({ placeId: shops.googlePlaceId })
      .from(shops)
      .where(
        inArray(
          shops.id,
          DEMO_SHOPS.map((s) => s.id),
        ),
      );
    expect(rows).toHaveLength(DEMO_SHOPS.length);
    for (const { placeId } of rows)
      expect(validatePlaceId(placeId ?? "")).toEqual({ ok: true, value: placeId });
    expect(new Set(rows.map((r) => r.placeId)).size).toBe(DEMO_SHOPS.length);
  });

  it("(fix 11 Dec) a re-run fills a demo shop's empty place id (shops seeded before it existed) and keeps an owner's own", async () => {
    await seed();
    const [brewShop, patel] = DEMO_SHOPS;
    const OWNERS = "ChIJOwnersOwnPlaceIdKept1234";
    await db().update(shops).set({ googlePlaceId: null }).where(eq(shops.id, brewShop.id));
    await db().update(shops).set({ googlePlaceId: OWNERS }).where(eq(shops.id, patel.id));
    const before = await counts();
    await seed();
    expect(await counts()).toEqual(before);
    const placeOf = async (id: (typeof DEMO_SHOPS)[number]["id"]) =>
      (await db().select({ p: shops.googlePlaceId }).from(shops).where(eq(shops.id, id)))[0]?.p;
    expect(await placeOf(brewShop.id)).toBe(brewShop.googlePlaceId);
    expect(await placeOf(patel.id)).toBe(OWNERS);
  });

  it("[P5-14] the demo social links come with a new demo shop only: links an owner cleared or changed stay so on a re-run; --reset brings them back", async () => {
    await resetDemo(dbAs("system"));
    await seed();
    const brewId = DEMO_SHOPS[0].id;
    const bakeId = DEMO_SHOPS[3].id;
    const linksOf = async (id: (typeof DEMO_SHOPS)[number]["id"]) =>
      (await db().select({ l: shops.socialLinks }).from(shops).where(eq(shops.id, id)))[0]?.l;
    expect(await linksOf(brewId)).toEqual(DEMO_SOCIAL_LINKS[brewId]);
    expect(await linksOf(bakeId)).toEqual(DEMO_SOCIAL_LINKS[bakeId]);
    const own = { website: "https://example.org/" };
    await db().update(shops).set({ socialLinks: {} }).where(eq(shops.id, brewId));
    await db().update(shops).set({ socialLinks: own }).where(eq(shops.id, bakeId));
    await seed();
    expect(await linksOf(brewId)).toEqual({});
    expect(await linksOf(bakeId)).toEqual(own);
    await resetDemo(dbAs("system"));
    await seed();
    expect(await linksOf(brewId)).toEqual(DEMO_SOCIAL_LINKS[brewId]);
  });
});

describe("[P3-14] demo seed: Brew & Bloom's offers, published as its demo owner (step B2, human chose option a)", () => {
  const brew = DEMO_SHOPS[0];
  const customerId = DEMO_ACCOUNTS.find((a) => a.key === "customer")?.id ?? "";
  const ownerId = DEMO_ACCOUNTS.find((a) => a.key === "owner")?.id ?? "";
  const DAY = 24 * 60 * 60 * 1000;
  const budgetKey = () => limiterKey(`offer-publish:shop:${brew.id}`);
  /** Each test starts from a fresh demo and Brew & Bloom's full publish budget (the key outlives --reset). */
  const fresh = async () => {
    await limiterRedis().del(budgetKey());
    await resetDemo(dbAs("system"));
  };
  const brewOffers = () =>
    db().select().from(offers).where(eq(offers.shopId, brew.id)).orderBy(offers.title);

  it("offers of every kind and audience at Brew & Bloom only, through the offer service with notifications off", async () => {
    await fresh();
    const result = await seed();
    expect(result.offers).toBe(DEMO_OFFER_TITLES.length);
    expect(result.offersSkipped).toBe(0);

    const rows = await brewOffers();
    expect(rows.map((o) => o.title).sort()).toEqual([...DEMO_OFFER_TITLES].sort());
    const byAudience = (a: string) => rows.filter((o) => o.audience === a && o.kind === "shop");
    // fix-qa-1212: three live offers everyone can see (a visitor's feed isn't one card).
    expect(byAudience("all")).toHaveLength(3);
    expect(byAudience("members")).toHaveLength(1);
    expect(byAudience("members")[0]?.ageRestricted).toBe(true);
    expect(byAudience("segment")).toHaveLength(1);
    expect(byAudience("segment")[0]?.audienceSegment).toBe("lapsed");
    expect(byAudience("private")).toHaveLength(1);
    // Yesterday's Drop (UK day), so Demo 4's owner can still publish today's.
    const drops = rows.filter((o) => o.kind === "daily_drop");
    expect(drops).toHaveLength(1);
    expect(drops[0]?.localDate).toBe(londonDate(new Date(Date.now() - DAY)));
    for (const o of rows) {
      expect(o.status).toBe("live");
      expect(o.notify).toBe(false);
      expect(o.createdBy).toBe(ownerId);
      if (o.audience !== "private") expect(o.bannerUploadId).not.toBeNull();
    }
    // Every banner is a ready, attached offer banner of Brew & Bloom's with its processed files.
    const bannerIds = [
      ...new Set(rows.flatMap((o) => (o.bannerUploadId ? [o.bannerUploadId] : []))),
    ];
    const banners = await db().select().from(uploads).where(inArray(uploads.id, bannerIds));
    expect(banners).toHaveLength(bannerIds.length);
    for (const b of banners) {
      expect(b).toMatchObject({ shopId: brew.id, purpose: "offer_banner", status: "ready" });
      expect(b.attachedAt).not.toBeNull();
      expect(b.variants?.length).toBeGreaterThan(0);
    }
    // No other shop has a seeded offer (only Brew & Bloom has an owner to write them as).
    const elsewhere = await db()
      .select({ id: offers.id })
      .from(offers)
      .where(
        inArray(
          offers.shopId,
          DEMO_SHOPS.slice(1).map((s) => s.id),
        ),
      );
    expect(elsewhere).toEqual([]);
  });

  it("sends no new-offer notification; the private offer targets the demo customer's membership only (one in-app send)", async () => {
    await fresh();
    const [{ start } = { start: "" }] = (await db().execute(
      sql`SELECT now()::text AS start`,
    )) as unknown as { start: string }[];
    await seed();
    // Nothing else the seed could have queued (any payload shape): only the one private-offer job.
    const since = await db()
      .select({ jobName: outbox.jobName })
      .from(outbox)
      .where(sql`${outbox.createdAt} > ${start}::timestamptz`);
    expect(since.map((j) => j.jobName)).toEqual(["private-offer"]);
    const rows = await brewOffers();
    const ids = rows.map((o) => o.id);
    const jobs = await db()
      .select({ jobName: outbox.jobName, payload: outbox.payload })
      .from(outbox)
      .where(inArray(sql<string>`${outbox.payload}->'data'->>'offerId'`, ids));
    expect(jobs.filter((j) => j.jobName === "offer_new")).toEqual([]);
    const privateOffer = rows.find((o) => o.audience === "private");
    expect(jobs.map((j) => j.jobName)).toEqual(["private-offer"]);
    expect((jobs[0]?.payload as { data?: unknown } | undefined)?.data).toEqual({
      offerId: privateOffer?.id,
    });
    const [own] = await db()
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, customerId),
          eq(memberships.shopId, brew.id),
          isNull(memberships.leftAt),
        ),
      );
    const targets = await db()
      .select()
      .from(privateOfferTargets)
      .where(eq(privateOfferTargets.shopId, brew.id));
    expect(targets).toEqual([
      expect.objectContaining({ offerId: privateOffer?.id, membershipId: own?.id, segment: null }),
    ]);
  });

  it("audits the run as the system (counts only) and each offer as the owner it was written as (SECURITY §3, §12)", async () => {
    await fresh();
    const before = new Date();
    await seed();
    const runs = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "demo.seed_as_owner"), gte(auditLogs.at, before)));
    expect(runs).toEqual([
      expect.objectContaining({
        actorId: null,
        actorRole: "system",
        entity: "shop",
        entityId: brew.id,
        meta: { offers: DEMO_OFFER_TITLES.length, skipped: 0 },
      }),
    ]);
    const writes = await db()
      .select({ actorId: auditLogs.actorId, action: auditLogs.action })
      .from(auditLogs)
      .where(
        and(
          inArray(auditLogs.action, ["offer.create", "offer.private_sent"]),
          gte(auditLogs.at, before),
        ),
      );
    expect(writes).toHaveLength(DEMO_OFFER_TITLES.length);
    for (const w of writes) expect(w.actorId).toBe(ownerId);
  });

  it("a second run publishes nothing (idempotent by shop, kind and title) and uses none of today's publish budget", async () => {
    await fresh();
    await seed();
    const first = (await brewOffers()).map((o) => o.id);
    const used = await limiterRedis().zcard(budgetKey());
    const again = await seed();
    expect(again.offers).toBe(0);
    expect((await brewOffers()).map((o) => o.id)).toEqual(first);
    expect(await limiterRedis().zcard(budgetKey())).toBe(used);
    // The seed's publishes leave most of the day's budget for Demo 4 (OFFER_PUBLISHES_PER_DAY = 20).
    expect(used).toBeLessThanOrEqual(6);
  });

  it("a publish budget already used up skips the published offers with a warning; the seed still succeeds", async () => {
    await fresh();
    for (let i = 0; i < OFFER_PUBLISHES_PER_DAY; i += 1)
      await limit({
        key: `offer-publish:shop:${brew.id}`,
        max: OFFER_PUBLISHES_PER_DAY,
        windowSec: 86_400,
        onError: "open",
      });
    const result = await seed();
    // Only the private offer (no publish budget) went in; the next run fills in the rest.
    expect(result.offers).toBe(1);
    expect(result.offersSkipped).toBe(DEMO_OFFER_TITLES.length - 1);
    await limiterRedis().del(budgetKey());
    expect((await seed()).offers).toBe(DEMO_OFFER_TITLES.length - 1);
  });

  it("yesterday's Drop already taken by the owner is skipped with a warning, not a failed seed (re-seed after a deploy)", async () => {
    await fresh();
    await seed();
    const [drop] = (await brewOffers()).filter((o) => o.kind === "daily_drop");
    // The owner's own Drop for that day under another title: the seed's Drop can't go in (one per UK day).
    await db()
      .update(offers)
      .set({ title: "The owner's own Drop" })
      .where(eq(offers.id, drop?.id ?? ""));
    const again = await seed();
    expect(again).toMatchObject({ offers: 0, offersSkipped: 1 });
  });

  it("a run that fails part-way still leaves its system audit row with the counts it reached (security review L1)", async () => {
    await fresh();
    await seed();
    const rows = await brewOffers();
    const shopOffer = rows.find((o) => o.audience === "all");
    const privateOffer = rows.find((o) => o.audience === "private");
    // Next run: one shop offer to publish again, then the private offer fails (the customer left Brew & Bloom).
    await db()
      .delete(offers)
      .where(inArray(offers.id, [shopOffer?.id ?? "", privateOffer?.id ?? ""]));
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(and(eq(memberships.userId, customerId), eq(memberships.shopId, brew.id)));
    const before = new Date();
    await expect(seed()).rejects.toThrow(/no Brew & Bloom membership/);
    const runs = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "demo.seed_as_owner"), gte(auditLogs.at, before)));
    expect(runs).toEqual([{ meta: { offers: 1, skipped: 0, failed: true } }]);
  });

  it("the demo owner's scope reaches Brew & Bloom only: RLS refuses a write at another demo shop", async () => {
    await fresh();
    await seed();
    const owner = ownerScopeForDemoSeed();
    expect(owner).toMatchObject({ shopId: brew.id, userId: ownerId, role: "owner" });
    const patel = DEMO_SHOPS[1];
    await expect(
      withScope(owner, (q) =>
        q.insert(offers).values({
          shopId: patel.id,
          kind: "shop",
          title: "Not ours",
          description: "Written under another shop's scope.",
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    const seen = await withScope(owner, (q) =>
      q.select({ id: offers.id }).from(offers).where(eq(offers.shopId, patel.id)),
    );
    expect(seen).toEqual([]);
  });
});

describe("[P4-08] demo seed: one fraud flag per rule", () => {
  it("[P4-08] after the seed every fraud rule has a flag (ids and numbers only); a re-run adds none", async () => {
    await seed();
    const ids = DEMO_FRAUD_FLAGS.map((f) => f.entityId);
    const rows = await db()
      .select({
        rule: fraudFlags.rule,
        details: fraudFlags.details,
        severity: fraudFlags.severity,
        status: fraudFlags.status,
      })
      .from(fraudFlags)
      .where(inArray(fraudFlags.entityId, ids));
    const rules = new Set(rows.map((r) => r.rule));
    for (const rule of Object.values(FRAUD_RULES)) expect(rules, rule).toContain(rule);
    // Each passes its rule's allow-list; every severity is there for the monitor's filters; some are closed.
    for (const r of rows) expect(() => parseFlagEvidence(r.rule, r.details)).not.toThrow();
    expect(new Set(rows.map((r) => r.severity))).toEqual(new Set(["low", "medium", "high"]));
    expect(rows.some((r) => r.status !== "open")).toBe(true);
    await seed();
    const again = await db()
      .select({ id: fraudFlags.id })
      .from(fraudFlags)
      .where(inArray(fraudFlags.entityId, ids));
    expect(again).toHaveLength(rows.length);
  });

  it("[P4-08] demo flags come only through the demo seed's guard (never in production or the web process)", async () => {
    const { assertDemoSeedRuns } = await import("@/server/db/demo-seed");
    expect(() => {
      assertDemoSeedRuns("production", "worker");
    }).toThrow();
    expect(() => {
      assertDemoSeedRuns("staging", "web");
    }).toThrow();
  });
});

/**
 * The Market's sellers outlive `--reset` by design (their moderation records are kept), so the P4-10 tests start from no
 * Market: test-only cleanup as the test database's owner (the retention guard binds the worker role, which the seed
 * uses). Their listings and listing photos' rows go first (an upload's owner is ON DELETE RESTRICT); the files stay in
 * the test bucket, under ids never used again.
 */
const MARKET_SELLERS = Object.values(DEMO_SELLER_IDS);
async function clearMarket(): Promise<void> {
  await db().delete(moderationItems).where(inArray(moderationItems.subjectUserId, MARKET_SELLERS));
  await db().delete(listings).where(inArray(listings.sellerId, MARKET_SELLERS));
  await db()
    .delete(uploads)
    .where(and(eq(uploads.purpose, "listing"), inArray(uploads.ownerUserId, MARKET_SELLERS)));
  await db().delete(users).where(inArray(users.id, MARKET_SELLERS));
  // The earlier tests' seeds used the demo customer's report allowance and the sellers' daily listing slots and
  // upload quota.
  await clearLimits([DEMO_CUSTOMER_ID, ...MARKET_SELLERS]);
}
async function clearLimits(ids: readonly string[]): Promise<void> {
  // One walk for all of them, over this worker's keys only, and never `KEYS`: that held Redis past the limiter's
  // 750 ms deadline (KI-248).
  const all = await scanKeys(env().REDIS_URL, `${env().REDIS_KEY_PREFIX}*`);
  const keys = all.filter((k) => ids.some((id) => k.includes(id)));
  if (keys.length > 0) await limiterRedis().del(...keys);
}

describe("[P4-10] demo seed: the Market and this week's game board (step D1)", () => {
  const SELLERS = Object.values(DEMO_SELLER_IDS);
  const PLAYERS = Object.values(DEMO_PLAYER_IDS);
  const sellerListings = () =>
    db()
      .select({
        id: listings.id,
        sellerId: listings.sellerId,
        title: listings.title,
        status: listings.status,
        category: listings.category,
        heldTerms: listings.heldTerms,
      })
      .from(listings)
      .where(inArray(listings.sellerId, SELLERS));
  const outboxSince = (at: Date) =>
    db()
      .select({ queue: outbox.queue, jobName: outbox.jobName })
      .from(outbox)
      .where(gte(outbox.createdAt, at));

  it("lists every category through the services: vape held, a first listing pending, the handbag removed with an open appeal, one open report, Jon blocked", async () => {
    await clearMarket();
    await resetDemo(dbAs("system"));
    const before = new Date();
    const first = await seedWithBoard();
    expect(first.sellers).toBe(DEMO_SELLERS.length);
    expect(first.market).toMatchObject({
      listings: DEMO_LISTINGS.length,
      listingsSkipped: 0,
      reports: 2,
      removed: 1,
      appeals: 1,
      blocks: 1,
      scores: PLAYERS.length,
    });

    const rows = await sellerListings();
    expect(rows.map((r) => r.title).sort()).toEqual(DEMO_LISTINGS.map((l) => l.title).sort());
    const categories = new Set(rows.filter((r) => r.status === "active").map((r) => r.category));
    for (const c of [
      "electronics",
      "home",
      "fashion",
      "kids",
      "sports",
      "books",
      "vehicles",
      "collectibles",
      "other",
    ])
      expect(categories, c).toContain(c);
    const byTitle = new Map(rows.map((r) => [r.title, r]));
    expect(byTitle.get("Disposable vape bundle")).toMatchObject({ status: "pending_review" });
    expect(byTitle.get("Disposable vape bundle")?.heldTerms?.length).toBeGreaterThan(0);
    expect(byTitle.get("10-inch tablet, 64 GB, Wi-Fi")).toMatchObject({
      status: "pending_review",
      heldTerms: null,
    });
    expect(byTitle.get("Designer handbag, brand new")?.status).toBe("removed");
    expect(rows.filter((r) => r.status === "active")).toHaveLength(DEMO_LISTINGS.length - 3);

    const open = await db()
      .select({ targetId: moderationItems.targetId })
      .from(moderationItems)
      .where(
        and(inArray(moderationItems.subjectUserId, SELLERS), eq(moderationItems.status, "open")),
      );
    expect(open.map((o) => o.targetId).sort()).toEqual(
      ["Disposable vape bundle", "10-inch tablet, 64 GB, Wi-Fi", "Garden tools bundle"]
        .map((t) => byTitle.get(t)?.id)
        .sort(),
    );
    const reports = await db()
      .select({ id: moderationReports.id })
      .from(moderationReports)
      .where(eq(moderationReports.reporterId, DEMO_CUSTOMER_ID));
    expect(reports).toHaveLength(2);
    const appeals = await db()
      .select({ status: moderationAppeals.status })
      .from(moderationAppeals)
      .where(eq(moderationAppeals.sellerId, DEMO_SELLER_IDS.nadia));
    expect(appeals).toEqual([{ status: "open" }]);
    expect(await readQueueCounts(moderatorScopeForDemoSeed())).toMatchObject({ appeals: 1 });
    const blocks = await db()
      .select({ blockedId: userBlocks.blockedId })
      .from(userBlocks)
      .where(eq(userBlocks.blockerId, DEMO_CUSTOMER_ID));
    expect(blocks).toEqual([{ blockedId: DEMO_SELLER_IDS.jon }]);

    // Design check MEDIUM 6: the market writes only moderation notices (in-app/push), never a fraud, game or email job.
    const jobs = new Set((await outboxSince(before)).map((r) => `${r.queue}:${r.jobName}`));
    expect(jobs).toContain("notifications:moderation-notice");
    for (const job of jobs) expect(job).not.toMatch(/^(fraud|game|email)[:-]/);
    const [run] = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "demo.seed_market"), gte(auditLogs.at, before)));
    expect(run?.meta).toMatchObject({ listings: DEMO_LISTINGS.length, scores: PLAYERS.length });
  }, 180_000);

  it("this week's Brew & Bloom board: four regulars opted in with a scored, unrewarded game", async () => {
    const week = boardWeek(new Date());
    const sessions = await db()
      .select({
        userId: gameSessions.userId,
        status: gameSessions.status,
        score: gameSessions.score,
        shopId: gameSessions.shopId,
      })
      .from(gameSessions)
      .where(and(inArray(gameSessions.userId, PLAYERS), gte(gameSessions.ukDay, week)));
    expect(new Set(sessions.map((s) => s.userId))).toEqual(new Set(PLAYERS));
    for (const s of sessions)
      expect(s).toMatchObject({ status: "scored", shopId: DEMO_SHOPS[0].id });
    const profiles = await db()
      .select({ boardOptIn: gameProfiles.boardOptIn })
      .from(gameProfiles)
      .where(inArray(gameProfiles.userId, PLAYERS));
    expect(profiles.map((p) => p.boardOptIn)).toEqual(PLAYERS.map(() => true));
    const rewards = await outboxSince(new Date(Date.now() - 10 * 60_000));
    expect(rewards.filter((r) => r.queue === "game")).toEqual([]);
  });

  it("a second run adds nothing and doesn't throw (design check MEDIUM 5)", async () => {
    const before = await sellerListings();
    const again = await seedWithBoard();
    expect(again.sellers).toBe(0);
    expect(again.market).toEqual({
      listings: 0,
      listingsSkipped: 0,
      approved: 0,
      reports: 0,
      removed: 0,
      appeals: 0,
      blocks: 0,
      scores: 0,
      photos: 0,
      photosSkipped: 0,
    });
    expect((await sellerListings()).map((r) => [r.id, r.status]).sort()).toEqual(
      before.map((r) => [r.id, r.status]).sort(),
    );
    const reports = await db()
      .select({ id: moderationReports.id })
      .from(moderationReports)
      .where(eq(moderationReports.reporterId, DEMO_CUSTOMER_ID));
    expect(reports).toHaveLength(2);
  }, 120_000);

  it("a seller's seed scope sees and changes only that seller's own listings", async () => {
    const leo = customerScopeForDemoSeed("leo");
    const mine = await loadMyListings(leo);
    expect(mine.length).toBeGreaterThan(0);
    const leoTitles = DEMO_LISTINGS.filter((l) => l.seller === "leo").map((l) => l.title);
    for (const l of mine) expect(leoTitles).toContain(l.title);
    const tablet = (await sellerListings()).find((r) => r.title === "10-inch tablet, 64 GB, Wi-Fi");
    if (!tablet) throw new Error("no tablet listing");
    const seen = await withScope(leo, (q) =>
      q.select({ id: listings.id }).from(listings).where(eq(listings.id, tablet.id)),
    );
    expect(seen).toEqual([]);
    const edit = editListing(leo, {
      listingId: tablet.id,
      version: 1,
      title: "Taken over",
      description: "Not mine to change.",
      pricePence: 100,
      category: "mobiles",
      area: { label: "Camden, NW1", district: "NW1" },
      sellerType: "private",
      photoIds: [],
      rulesAccepted: true,
      business: null,
    } as never);
    await expect(edit).rejects.toSatisfy((e) => e instanceof AppError && e.code === "NOT_FOUND");
  });

  it("a demo listing that expired is listed again; the removed handbag is not (final review MEDIUM 2)", async () => {
    const roofBars = (await sellerListings()).find(
      (r) => r.title === "Roof bars for a family hatchback",
    );
    if (!roofBars) throw new Error("no roof bars listing");
    await db()
      .update(listings)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(listings.id, roofBars.id));
    const again = await seed();
    expect(again.market).toMatchObject({ listings: 1, removed: 0, appeals: 0 });
    const roof = (await sellerListings()).filter((r) => r.title === roofBars.title);
    expect(roof).toHaveLength(2);
    expect(roof.find((r) => r.id !== roofBars.id)?.status).toBe("active");
    expect(
      (await sellerListings()).filter((r) => r.title === "Designer handbag, brand new"),
    ).toHaveLength(1);
  }, 120_000);

  it("a paused game skips the board without failing the seed (final review MEDIUM 1)", async () => {
    const setPaused = (enabled: boolean) =>
      db()
        .insert(featureFlags)
        .values({ key: "game_paused", enabled, description: "test" })
        .onConflictDoUpdate({ target: featureFlags.key, set: { enabled } });
    await setPaused(true);
    try {
      const run = await seedWithBoard();
      expect(run.market).toMatchObject({ scores: 0 });
    } finally {
      await setPaused(false);
    }
  }, 120_000);

  it("--reset keeps the sellers and their moderation records; the next seed adds no listing and no open item (DECISIONS 13 Dec)", async () => {
    const openItems = () =>
      db()
        .select({ id: moderationItems.id })
        .from(moderationItems)
        .where(eq(moderationItems.status, "open"));
    const listingsBefore = (await sellerListings()).map((r) => r.id).sort();
    const openBefore = (await openItems()).length;
    await resetDemo(dbAs("system"));
    expect((await sellerListings()).map((r) => r.id).sort()).toEqual(listingsBefore);
    expect(
      await db().select({ id: users.id }).from(users).where(inArray(users.id, SELLERS)),
    ).toHaveLength(SELLERS.length);
    const again = await seed();
    expect(again.market).toMatchObject({ listings: 0, approved: 0, removed: 0, appeals: 0 });
    expect((await sellerListings()).map((r) => r.id).sort()).toEqual(listingsBefore);
    expect((await openItems()).length).toBe(openBefore);
    // The demo customer was re-created: Jon is blocked again.
    expect(
      await db()
        .select({ blockedId: userBlocks.blockedId })
        .from(userBlocks)
        .where(eq(userBlocks.blockerId, DEMO_CUSTOMER_ID)),
    ).toEqual([{ blockedId: DEMO_SELLER_IDS.jon }]);
  }, 180_000);
});

describe("[P4-10] demo seed: the Market listings' product photos (step D2)", () => {
  const PHOTOS_PER_LISTING = 3;
  /** A fixture's camera EXIF and GPS: the pipeline must drop both before any copy is stored. */
  const SECRET = "demo-photo-home-secret";
  let photoDir = "";
  const seedWithPhotos = () =>
    runDemoSeed(dbAs("system"), { ...cfg(), listingPhotos: { dir: photoDir } });

  /** Stand-ins for the committed assets: small JPEGs with EXIF and GPS, three per demo listing, with sources. */
  beforeAll(async () => {
    await ensureBucket();
    photoDir = await mkdtemp(path.join(tmpdir(), "demo-photos-"));
    const sources = [];
    for (const [i, l] of DEMO_LISTINGS.entries())
      for (let n = 1; n <= PHOTOS_PER_LISTING; n += 1) {
        const file = `listing-${String(i)}-${String(n)}.jpg`;
        const body = await sharp({
          create: {
            width: 480,
            height: 360,
            channels: 3,
            background: { r: 40 * n, g: 12 * i, b: 90 },
          },
        })
          .jpeg()
          .withExif({
            IFD0: { Make: "PhoneCam", Copyright: SECRET },
            IFD3: {
              GPSLatitudeRef: "N",
              GPSLatitude: "51/1 30/1 0/1",
              GPSLongitudeRef: "W",
              GPSLongitude: "0/1 7/1 0/1",
            },
          })
          .toBuffer();
        await writeFile(path.join(photoDir, file), body);
        sources.push({
          file,
          listing: l.title,
          page: `https://www.pexels.com/photo/demo-${String(i)}-${String(n)}/`,
          photographer: "Test Photographer",
          licence: "Pexels License",
          fetched: "2026-12-13",
        });
      }
    await writeFile(path.join(photoDir, "sources.json"), JSON.stringify(sources));
  });

  const photoRows = () =>
    db()
      .select({
        listingId: listings.id,
        title: listings.title,
        status: listings.status,
        sellerId: listings.sellerId,
        uploadId: listingPhotos.uploadId,
        position: listingPhotos.position,
      })
      .from(listingPhotos)
      .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
      .where(inArray(listings.sellerId, MARKET_SELLERS))
      .orderBy(listings.title, listingPhotos.position);
  const sellerUploads = () =>
    db()
      .select({ id: uploads.id, status: uploads.status, owner: uploads.ownerUserId })
      .from(uploads)
      .where(and(eq(uploads.purpose, "listing"), inArray(uploads.ownerUserId, MARKET_SELLERS)));
  const noMetadata = async (body: Buffer | undefined, label: string) => {
    if (!body) throw new Error(`no file: ${label}`);
    expect(body.includes(Buffer.from(SECRET)), label).toBe(false);
    // The AVIF variant: sharp blocks its HEIF loader by default (as tests/integration/listing-uploads.test.ts).
    sharp.unblock({ operation: ["VipsForeignLoadHeifBuffer"] });
    const meta = await sharp(body).metadata();
    expect(meta.exif, label).toBeUndefined();
  };

  it("every demo listing gets its photos through the P2-05 pipeline: ready, in order, no EXIF or GPS; the public copy only while live", async () => {
    await clearMarket();
    await resetDemo(dbAs("system"));
    const first = await seedWithPhotos();
    expect(first.market).toMatchObject({
      listings: DEMO_LISTINGS.length,
      photos: DEMO_LISTINGS.length * PHOTOS_PER_LISTING,
      photosSkipped: 0,
    });

    const rows = await photoRows();
    const byTitle = Map.groupBy(rows, (r) => r.title);
    expect([...byTitle.keys()].sort()).toEqual(DEMO_LISTINGS.map((l) => l.title).sort());
    for (const [title, photos] of byTitle)
      expect(
        photos.map((p) => p.position),
        title,
      ).toEqual([0, 1, 2]);
    const ups = await sellerUploads();
    expect(ups).toHaveLength(rows.length);
    for (const u of ups) expect(u.status).toBe("ready");
    // Each photo is the seller's own upload, on that seller's listing.
    const owner = new Map(ups.map((u) => [u.id, u.owner]));
    for (const r of rows) expect(owner.get(r.uploadId)).toBe(r.sellerId);

    for (const [title, photos] of byTitle) {
      const id = photos[0]?.uploadId ?? "";
      const ref = { id, purpose: "listing" as const, shopId: null };
      expect(await privateStorage.exists(incomingKeyOf(ref)), title).toBe(false);
      const variants = await privateStorage.list(variantPrefixOf(ref));
      expect(variants.length, title).toBeGreaterThan(0);
      for (const key of variants) await noMetadata((await privateStorage.get(key))?.body, key);
    }

    // The listing's own job publishes exactly the live listings' photos (pending, held and removed ones stay private).
    await syncListingPhotos(systemScope("test: demo photos"), {
      uploadIds: rows.map((r) => r.uploadId),
    });
    for (const r of rows) {
      const copies = await storage.list(listingPublicPrefixOf({ id: r.uploadId }));
      expect(copies.length > 0, `${r.title} (${r.status})`).toBe(r.status === "active");
    }
    const live = rows.find((r) => r.status === "active");
    const [copy] = await storage.list(listingPublicPrefixOf({ id: live?.uploadId ?? "" }), 1);
    await noMetadata((await storage.get(copy ?? ""))?.body, copy ?? "public copy");
  }, 300_000);

  it("a re-run, and a run after --reset (which keeps the sellers), uploads nothing again", async () => {
    const before = (await sellerUploads()).map((u) => u.id).sort();
    const again = await seedWithPhotos();
    expect(again.market).toMatchObject({ listings: 0, photos: 0, photosSkipped: 0 });
    await resetDemo(dbAs("system"));
    const afterReset = await seedWithPhotos();
    expect(afterReset.market).toMatchObject({ listings: 0, photos: 0, photosSkipped: 0 });
    expect((await sellerUploads()).map((u) => u.id).sort()).toEqual(before);
  }, 180_000);

  it("a live listing without photos gets them on a later run through the seller's edit; a refusal leaves it for the run after", async () => {
    const title = "Solid oak coffee table";
    const priya = customerScopeForDemoSeed("priya");
    const oak = (await loadMyListings(priya)).find((l) => l.title === title);
    if (!oak) throw new Error("no oak table listing");
    const form = await readOwnListingForEdit(priya, oak.id);
    if (!form) throw new Error("no edit form");
    // As if seeded before D2: the seller took the photos off.
    await editListing(priya, {
      listingId: oak.id,
      version: form.version,
      title: form.title,
      description: form.description,
      pricePence: form.pricePence,
      category: form.category,
      area: { label: form.areaLabel, district: "E14" },
      sellerType: "private",
      photoIds: [],
      rulesAccepted: true,
      business: null,
    } as never);
    const oakPhotos = async () => (await photoRows()).filter((r) => r.listingId === oak.id);
    expect(await oakPhotos()).toEqual([]);

    // Today's upload quota already used: the seed warns, skips the photos and still succeeds.
    await clearLimits([DEMO_SELLER_IDS.priya]);
    expect(
      await reserveUploadQuota({ userId: DEMO_SELLER_IDS.priya, size: UPLOAD_QUOTA.bytes }),
    ).toMatchObject({ kind: "ok" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const refused = await seedWithPhotos();
      expect(refused.market).toMatchObject({ listings: 0, photos: 0, photosSkipped: 1 });
      expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
        `[db] demo listing "${title}" photos not seeded (RATE_LIMITED); the next run adds them`,
      );
    } finally {
      warn.mockRestore();
    }
    expect(await oakPhotos()).toEqual([]);

    await clearLimits([DEMO_SELLER_IDS.priya]);
    const next = await seedWithPhotos();
    expect(next.market).toMatchObject({
      listings: 0,
      photos: PHOTOS_PER_LISTING,
      photosSkipped: 0,
    });
    const added = await oakPhotos();
    expect(added.map((p) => p.position)).toEqual([0, 1, 2]);
    expect(added[0]).toMatchObject({ listingId: oak.id, status: "active" });
  }, 180_000);

  it("--reset refuses, before any file goes, while a demo person's own listing is inside its retention; past it, their listing photos' files go before the rows", async () => {
    const aisha = mintCustomerScope({ userId: DEMO_CUSTOMER_ID });
    await confirmAdult(aisha, { year: 1990, month: 1 });
    await clearLimits([DEMO_CUSTOMER_ID]);
    const body = await sharp({
      create: { width: 320, height: 240, channels: 3, background: "#4a6" },
    })
      .jpeg()
      .toBuffer();
    const issued = await issueListingUpload(aisha, {
      contentType: "image/jpeg",
      size: body.length,
    });
    const put = await fetch(issued.url, {
      method: "PUT",
      headers: issued.headers,
      body: new Uint8Array(body),
    });
    expect(put.status).toBe(200);
    await submitUpload(aisha, issued.uploadId);
    expect(await runImageJob({ uploadId: issued.uploadId }, aisha)).toMatchObject({
      status: "ready",
    });
    await createListing(
      aisha,
      listingInput.parse({
        title: "Kids' bike with stabilisers",
        description: "Small bike for a four-year-old, with stabilisers. Collection only.",
        pricePence: 2_000,
        category: "kids",
        area: "Camden, NW1",
        sellerType: "private",
        phone: "020 7946 0145",
        phoneHidden: false,
        photoIds: [issued.uploadId],
        rulesAccepted: true,
      }),
    );
    const ref = { id: issued.uploadId, purpose: "listing" as const, shopId: null };
    // As if it went live: a public copy beside the private variants.
    await storage.put(`${listingPublicPrefixOf(ref)}copy.webp`, Buffer.from("x"), "image/webp");
    const aishaRows = async () => ({
      users: (await db().select({ id: users.id }).from(users).where(eq(users.id, DEMO_CUSTOMER_ID)))
        .length,
      listings: (
        await db()
          .select({ id: listings.id })
          .from(listings)
          .where(eq(listings.sellerId, DEMO_CUSTOMER_ID))
      ).length,
      uploads: (await db().select({ id: uploads.id }).from(uploads).where(eq(uploads.id, ref.id)))
        .length,
    });
    expect(await aishaRows()).toEqual({ users: 1, listings: 1, uploads: 1 });

    // Inside the listings retention window the worker may not delete it: the reset refuses before any file goes.
    const shopFiles: string[] = [];
    const peopleFiles: string[][] = [];
    const removeShop = async (shopId: string) => {
      shopFiles.push(shopId);
      return 0;
    };
    await expect(
      resetDemo(dbAs("system"), removeShop, async (_db, ids) => {
        peopleFiles.push([...ids]);
        return 0;
      }),
    ).rejects.toThrow(DemoListingsHeld);
    expect(shopFiles).toEqual([]);
    expect(peopleFiles).toEqual([]);
    expect(await aishaRows()).toEqual({ users: 1, listings: 1, uploads: 1 });
    expect(await privateStorage.list(variantPrefixOf(ref))).not.toEqual([]);

    // Past the window (as if it ended 31 days ago): files first; a storage failure keeps every row.
    await db()
      .update(listings)
      .set({ expiresAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) })
      .where(eq(listings.sellerId, DEMO_CUSTOMER_ID));
    // Her first listing still waits in the moderation queue: an open item holds the reset too (security review LOW
    // 5: deleting the listing would leave the item open on a gone listing), again before any file goes.
    const openItems = await db()
      .select({ id: moderationItems.id })
      .from(moderationItems)
      .innerJoin(listings, eq(listings.id, moderationItems.targetId))
      .where(
        and(
          eq(listings.sellerId, DEMO_CUSTOMER_ID),
          eq(moderationItems.kind, "listing"),
          eq(moderationItems.status, "open"),
        ),
      );
    expect(openItems).toHaveLength(1);
    await expect(
      resetDemo(dbAs("system"), removeShop, async (_db, ids) => {
        peopleFiles.push([...ids]);
        return 0;
      }),
    ).rejects.toThrow(DemoListingsHeld);
    expect(shopFiles).toEqual([]);
    expect(peopleFiles).toEqual([]);
    // Decided, as a moderator would: the reset may go on.
    await db()
      .update(moderationItems)
      .set({ status: "decided", decidedAt: new Date() })
      .where(
        inArray(
          moderationItems.id,
          openItems.map((i) => i.id),
        ),
      );
    await expect(
      resetDemo(dbAs("system"), removeShop, async (_db, ids) => {
        peopleFiles.push([...ids]);
        throw new Error("storage down");
      }),
    ).rejects.toThrow("storage down");
    expect(peopleFiles[0]).toContain(DEMO_CUSTOMER_ID);
    for (const id of MARKET_SELLERS) expect(peopleFiles[0]).not.toContain(id);
    expect(await aishaRows()).toEqual({ users: 1, listings: 1, uploads: 1 });

    const sellersBefore = (await sellerUploads()).map((u) => u.id).sort();
    expect(await resetDemo(dbAs("system"))).toEqual({ users: 15, shops: 5 });
    expect(await aishaRows()).toEqual({ users: 0, listings: 0, uploads: 0 });
    expect(await privateStorage.list(variantPrefixOf(ref))).toEqual([]);
    expect(await storage.list(listingPublicPrefixOf(ref))).toEqual([]);
    // The sellers' photos stay with their listings.
    expect((await sellerUploads()).map((u) => u.id).sort()).toEqual(sellersBefore);
    await seed();
  }, 180_000);
  it("--reset locks the demo people's rows before its check, so nothing can list as them until it ends (security review LOW 3)", async () => {
    const pgCode = (e: unknown): string | undefined => {
      const err = e as { code?: string; cause?: { code?: string } } | null;
      return err?.code ?? err?.cause?.code;
    };
    // Inside the reset's file step (after its check): a listing, upload or report naming a demo person checks its
    // foreign key with FOR KEY SHARE on that person's row, which the reset holds FOR UPDATE.
    const probes: (string | undefined)[] = [];
    const removeShop = async () => {
      if (probes.length > 0) return 0;
      const blocked = await db()
        .transaction(async (t) => {
          await t.execute(sql`SET LOCAL lock_timeout = '300ms'`);
          await t.execute(
            sql`SELECT 1 FROM users WHERE id = ${DEMO_CUSTOMER_ID}::uuid FOR KEY SHARE`,
          );
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      probes.push(pgCode(blocked) ?? "not blocked");
      return 0;
    };
    expect(await resetDemo(dbAs("system"), removeShop, async () => 0)).toEqual({
      users: 15,
      shops: 5,
    });
    expect(probes).toEqual(["55P03"]); // lock_not_available
    await seed();
  }, 120_000);

  it("the reset's photo file removal takes demo people only, and only where the demo seed may run (security review MEDIUM 1)", async () => {
    const stranger = await makeUser();
    await expect(
      removeListingPhotoFiles(dbAs("system"), [DEMO_CUSTOMER_ID, stranger.id]),
    ).rejects.toThrow(/not demo people; nothing was removed/);
    expect(await removeListingPhotoFiles(dbAs("system"), [DEMO_CUSTOMER_ID])).toBe(0);
    // As the web process would be (the guard throws before any query, so the pools stay as they are).
    const g = globalThis as unknown as { __mozDbProcess?: string | undefined };
    const previous = g.__mozDbProcess;
    g.__mozDbProcess = "web";
    try {
      await expect(removeListingPhotoFiles(dbAs("system"), [DEMO_CUSTOMER_ID])).rejects.toThrow(
        /runs in the worker only/,
      );
    } finally {
      g.__mozDbProcess = previous;
    }
  });

  it("a worker that ran a photo's image job first doesn't fail the seed: a ready upload is used, an unfinished one skips that listing's photos (security review MEDIUM 2)", async () => {
    const priya = customerScopeForDemoSeed("priya");
    await clearLimits([DEMO_SELLER_IDS.priya]);
    const [one] = await readPhotoSources(photoDir);
    if (!one) throw new Error("no fixture photo");
    // The worker took the job from submitUpload's outbox row and finished it: this run's job finds it not submitted.
    const mine: ImageJobResult[] = [];
    const workerFinished: PhotoJobRunner = async (input, scope) => {
      expect(await runImageJob(input, scope)).toMatchObject({ status: "ready" });
      const again = await runImageJob(input, scope);
      mine.push(again);
      return again;
    };
    const [ready] = await uploadListingPhotos(priya, photoDir, [one], workerFinished);
    expect(mine).toEqual([expect.objectContaining({ skipped: "not-submitted" })]);
    const [row] = await db()
      .select({ status: uploads.status })
      .from(uploads)
      .where(eq(uploads.id, ready ?? ""));
    expect(row?.status).toBe("ready");

    // The worker holds it and hasn't finished (lost-race, the upload still submitted): a skip, never a failure.
    const workerBusy: PhotoJobRunner = async (input) => ({
      uploadId: input.uploadId,
      skipped: "lost-race",
    });
    const raced = await uploadListingPhotos(priya, photoDir, [one], workerBusy).then(
      () => null,
      (e: unknown) => e,
    );
    expect(raced).toBeInstanceOf(DemoPhotoRaced);
    expect(photoSkipped(raced)).toBe(true);

    // [P5-14] How the worker's own run ended: only a refused photo stops the seed (it runs in every staging release).
    for (const status of ["rejected", "failed", "expired"] as const) {
      const ended =
        status === "expired"
          ? { status, submittedAt: null, discardedAt: new Date() }
          : { status, reason: "stalled", processedAt: new Date() };
      const workerEnded: PhotoJobRunner = async (input) => {
        await db().update(uploads).set(ended).where(eq(uploads.id, input.uploadId));
        return { uploadId: input.uploadId, skipped: "not-submitted" };
      };
      const stopped = await uploadListingPhotos(priya, photoDir, [one], workerEnded).then(
        () => null,
        (e: unknown) => e,
      );
      expect(stopped).toBeInstanceOf(Error);
      expect((stopped as Error).message).toContain(status);
      expect(photoSkipped(stopped), status).toBe(status !== "rejected");
    }

    // Through the seed (the staging release step): every photo job lost to a busy worker. The seed succeeds, lists
    // every listing and skips each one's photos with one line; the next run adds them.
    await clearMarket();
    await resetDemo(dbAs("system"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const out = await runDemoSeed(dbAs("system"), {
        ...cfg(),
        listingPhotos: { dir: photoDir, runJob: workerBusy },
      });
      expect(out.market).toMatchObject({
        listings: DEMO_LISTINGS.length,
        photos: 0,
        photosSkipped: DEMO_LISTINGS.length,
      });
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("(RACED)"));
      expect(lines).toHaveLength(DEMO_LISTINGS.length);
    } finally {
      warn.mockRestore();
    }
    expect(await photoRows()).toEqual([]);
  }, 180_000);
});
