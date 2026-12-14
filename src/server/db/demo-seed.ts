import "server-only";
import { createHmac, hkdfSync } from "node:crypto";
import { symmetricEncrypt } from "better-auth/crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { type MemberId, type ShopCode, type ShopId, parseShopId } from "@/lib/brand";
import { normaliseMemberId, normaliseShopCode } from "@/lib/codes";
import type { LngLat } from "@/lib/geo";
import { TEMPLATES } from "@/lib/loyalty/programme";
import { buildRecap, recapRunMonth } from "@/lib/recap";
import { REFERRAL_FLAG_RULES } from "@/lib/referrals";
import type { QuickPick } from "@/lib/requests";
import { hashPassword } from "@/server/auth/password";
import { type DemoMarketResult, seedDemoMarket } from "@/server/db/demo-market";
import { type DemoPhotoOption, removeListingPhotoFiles } from "@/server/db/demo-photos";
import {
  DEMO_BREW_OWNER_ID,
  DEMO_BREW_SHOP_ID,
  DEMO_CUSTOMER_ID,
  DEMO_FRIEND_IDS,
  DEMO_MODERATOR_ID,
  DEMO_OTHER_ACCOUNT_IDS,
  DEMO_SELLER_IDS,
} from "@/server/demo-ids";
import { env } from "@/server/env";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { removeShopFiles } from "@/server/services/shop-archive";
import {
  DEMO_BREW_PLACE_ID,
  DEMO_CUSTOMER_JOINED_DAYS,
  DEMO_HAPPY_HOURS,
  DEMO_MEMBERS,
  type EngagementShop,
  type SeedTx,
  type ShopKey,
  customerBirthday,
  recordSeedConsent,
  seedDemoOffers,
  seedEngagement,
} from "./demo-engagement";
import { seedFraudFlags } from "./demo-fraud";
import { LOAD_EMAIL_DOMAIN, loadIdLike } from "./load-seed";
import { type DbProcess, dbProcess } from "./process";
import {
  accounts,
  adminMembers,
  customerProfiles,
  fraudFlags,
  ledgerEntries,
  listings,
  loyaltyPrograms,
  memberships,
  moderationItems,
  monthlyRecaps,
  passkeys,
  referrals,
  referralSettings,
  shops,
  shopStaff,
  staffInvites,
  twoFactors,
  uploads,
  users,
} from "./schema";
import type { Database } from "./client";

/**
 * Demo data (P0-16, TESTING §6): the three demo shops and one account per role, for local work and staging.
 *
 * - **Idempotent.** Rows have fixed ids and are inserted with ON CONFLICT DO NOTHING, so a re-run adds only
 *   what is missing and never overwrites a change made during a demo. `--reset` deletes the demo rows first.
 * - **No credential is stored or committed.** Passwords and TOTP secrets are derived (HKDF) from the
 *   environment's own key (`purposeKey("demo-seed")`), so each environment has different ones, a reset keeps
 *   them (authenticator apps keep working), and `pnpm demo:credentials` can show them again.
 * - **Staff and admins are pre-enrolled with TOTP** (C-07, audit SEC-2): with two-step verification already
 *   on, the password alone gives no session, so nobody holding just a demo password can enrol their own app.
 *
 * Later phases add their own demo data here (ledger history, offers, listings…) as those tables arrive; P3's
 * engagement data (offers, feedback, suggestions, happy hours, an announcement; P3-14) is in `demo-engagement.ts`.
 */

type AdminRole = (typeof adminMembers.$inferInsert)["role"];

/** Fixed demo values go through the same minting checks as real ones (C-56); a typo fails at load. */
function fixed<T>(value: string, parse: (s: string) => T | null): T {
  const out = parse(value);
  if (out === null) throw new Error(`demo seed: invalid fixed value ${value}`);
  return out;
}
const fixedShopId = (s: string): ShopId => fixed(s, parseShopId);
const fixedShopCode = (s: string): ShopCode => fixed(s, normaliseShopCode);
const fixedMemberId = (s: string): MemberId => fixed(s, normaliseMemberId);

export type DemoShop = {
  id: ShopId;
  slug: string;
  shopCode: ShopCode;
  name: string;
  category: string;
  description: string;
  addressLine1: string;
  town: string;
  postcode: string;
  location: LngLat;
  /**
   * Self-hosted demo photos (`public/demo/shops/`: the Molten reference's, PD-08; Patel's and Glow's are CC0 photos
   * from rawpixel, 27 Nov 2026, human: no placeholders in the demo). null would show the fallback coin.
   */
  logoUrl: string | null;
  coverUrl: string | null;
  /**
   * A Google place id of the right shape that names no real place, so "Post on Google" shows at every demo shop
   * (P3-14 gave Brew & Bloom `DEMO_BREW_PLACE_ID`; every demo shop since the 11 Dec fix, human: the rating showed only
   * "Send to the shop privately"). Google opens its own "place not found" page, never a real business's reviews.
   */
  googlePlaceId: string;
};

const photos = (key: string): { logoUrl: string; coverUrl: string } => ({
  logoUrl: `/demo/shops/${key}-logo.jpg`,
  coverUrl: `/demo/shops/${key}-cover.jpg`,
});

/** Invented addresses in real towns (never a real business's details). */
export const DEMO_SHOPS = [
  {
    id: fixedShopId(DEMO_BREW_SHOP_ID),
    slug: "brew-and-bloom-cafe",
    shopCode: fixedShopCode("BREW22"),
    name: "Brew & Bloom Café",
    category: "cafe",
    description: "Speciality coffee, fresh bakes and flowers by the canal.",
    addressLine1: "12 Lockside Walk",
    town: "Camden",
    postcode: "NW1 8AA",
    location: { lng: -0.1426, lat: 51.539 },
    ...photos("brew"),
    googlePlaceId: DEMO_BREW_PLACE_ID,
  },
  {
    id: fixedShopId("0199d3e0-0000-7000-8000-000000000012"),
    slug: "patels-corner-store",
    shopCode: fixedShopCode("PATE22"),
    name: "Patel's Corner Store",
    category: "convenience",
    description: "Your everyday essentials, open early till late.",
    addressLine1: "48 Granby Row",
    town: "Leicester",
    postcode: "LE1 6AA",
    location: { lng: -1.1332, lat: 52.6344 },
    ...photos("patel"),
    googlePlaceId: "ChIJDemoPatelsCornerStoreNotReal",
  },
  {
    id: fixedShopId("0199d3e0-0000-7000-8000-000000000013"),
    slug: "glow-studio",
    shopCode: fixedShopCode("GKQW22"),
    name: "Glow Studio",
    category: "beauty",
    description: "Skin, brows and nails in the Northern Quarter.",
    addressLine1: "7 Tib Yard",
    town: "Manchester",
    postcode: "M4 1AA",
    location: { lng: -2.2361, lat: 53.4839 },
    ...photos("glow"),
    googlePlaceId: "ChIJDemoGlowStudioNotReal",
  },
  // The Molten reference's other two shops, with its photos (human, 23 Nov 2026; DECISIONS "PD-08 demo shops"):
  // the demo Wallet shows the photo cards and "Show all" (five shops). Every demo shop has photos (human, 27 Nov).
  {
    id: fixedShopId("0199d3e0-0000-7000-8000-000000000014"),
    slug: "camden-bakehouse",
    shopCode: fixedShopCode("BAKE22"),
    name: "Camden Bakehouse",
    category: "bakery",
    description: "Sourdough, pastries and cupcakes baked every morning.",
    addressLine1: "3 Ferry Lane",
    town: "Camden",
    postcode: "NW1 8AB",
    location: { lng: -0.1531, lat: 51.5421 },
    ...photos("bake"),
    googlePlaceId: "ChIJDemoCamdenBakehouseNotReal",
  },
  {
    id: fixedShopId("0199d3e0-0000-7000-8000-000000000015"),
    slug: "pedal-and-co",
    shopCode: fixedShopCode("PEDA22"),
    name: "Pedal & Co.",
    category: "retail",
    description: "Bike repairs, servicing and commuter bikes.",
    addressLine1: "21 Spoke Yard",
    town: "Kentish Town",
    postcode: "NW5 2AA",
    location: { lng: -0.1415, lat: 51.5502 },
    ...photos("pedal"),
    googlePlaceId: "ChIJDemoPedalAndCoNotReal",
  },
] as const satisfies readonly DemoShop[];

type DemoAccount = {
  key: string;
  id: string;
  name: string;
  /** Shown by `pnpm demo:credentials`. */
  label: string;
  memberId?: MemberId;
  staff?: { shopId: string; role: "owner" | "staff" };
  admin?: AdminRole;
};

const BREW = DEMO_SHOPS[0].id;
if (BREW !== DEMO_BREW_SHOP_ID)
  throw new Error("demo seed: Brew & Bloom's id drifted from DEMO_BREW_SHOP_ID");
const BAKE = DEMO_SHOPS[3].id;

/**
 * fix-qa-1212 Visitor 3: demo social links, so the shop page shows its icons. Never a real person's or business's
 * account: the networks' own official accounts, a WhatsApp number in Ofcom's drama range (07700 900xxx) and the
 * reserved example.com. A link the shop's owner set later is never overwritten.
 */
export const DEMO_SOCIAL_LINKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [DEMO_SHOPS[0].id]: {
    instagram: "https://www.instagram.com/instagram",
    facebook: "https://www.facebook.com/facebook",
    whatsapp: "https://wa.me/447700900123",
    website: "https://example.com/",
  },
  [DEMO_SHOPS[3].id]: {
    instagram: "https://www.instagram.com/instagram",
    tiktok: "https://www.tiktok.com/@tiktok",
    x: "https://x.com/X",
  },
};

/** Approve-form quick-picks (P2-02) for the demo café and bakery; the others show none (their owner adds them). */
export const DEMO_QUICK_PICKS: Readonly<Record<string, readonly QuickPick[]>> = {
  [DEMO_SHOPS[0].id]: [
    { label: "Flat white", pricePence: 340 },
    { label: "Croissant", pricePence: 295 },
    { label: "Brunch plate", pricePence: 1250 },
    { label: "Flowers", pricePence: 1800 },
  ],
  [DEMO_SHOPS[3].id]: [
    { label: "Sourdough loaf", pricePence: 450 },
    { label: "Cinnamon bun", pricePence: 325 },
    { label: "Celebration cake", pricePence: 2400 },
  ],
};
const PEDAL = DEMO_SHOPS[4].id;
/** Brew & Bloom's demo owner (Maya Bloom in DEMO_ACCOUNTS). */
const DEMO_OWNER = DEMO_BREW_OWNER_ID;
/** The demo customer's progress at Brew & Bloom (P1-07 Wallet; DESIGN §15 sample data). */
const DEMO_BREW_PROGRESS = {
  purchaseCount: 12,
  progressGold: 720,
  ingotsCompleted: 3,
  lastVisitAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
};
/** The Molten reference's numbers at the other two photo shops (360 of 600, 1,400 of 2,000; PD-08). */
const DEMO_PROGRESS: Readonly<Record<string, typeof DEMO_BREW_PROGRESS>> = {
  [BREW]: DEMO_BREW_PROGRESS,
  [BAKE]: {
    purchaseCount: 6,
    progressGold: 360,
    ingotsCompleted: 1,
    lastVisitAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
  },
  [PEDAL]: {
    purchaseCount: 4,
    progressGold: 1_400,
    ingotsCompleted: 0,
    lastVisitAt: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000),
  },
};
/** The demo customer's mobile (E.164), from Ofcom's drama range 07700 900000–900999: never a real number. */
const DEMO_PHONE = "+447700900123";

/** One account per role. Staff and owner belong to Brew & Bloom Café. Names are invented. */
export const DEMO_ACCOUNTS = [
  {
    key: "customer",
    id: DEMO_CUSTOMER_ID,
    name: "Aisha Khan",
    label: "Customer (email link)",
    memberId: fixedMemberId("DEMQ22"),
  },
  {
    key: "staff",
    id: DEMO_OTHER_ACCOUNT_IDS.staff,
    name: "Tom Reed",
    label: "Shop staff, Brew & Bloom Café",
    staff: { shopId: BREW, role: "staff" },
  },
  {
    key: "owner",
    id: DEMO_OWNER,
    name: "Maya Bloom",
    label: "Shop owner, Brew & Bloom Café",
    staff: { shopId: BREW, role: "owner" },
  },
  {
    key: "admin-owner",
    id: DEMO_OTHER_ACCOUNT_IDS.adminOwner,
    name: "Demo Admin (owner)",
    label: "Admin: owner",
    admin: "owner",
  },
  {
    key: "admin-support",
    id: DEMO_OTHER_ACCOUNT_IDS.adminSupport,
    name: "Demo Admin (support)",
    label: "Admin: support",
    admin: "support",
  },
  {
    key: "admin-moderator",
    id: DEMO_MODERATOR_ID,
    name: "Demo Admin (moderator)",
    label: "Admin: moderator",
    admin: "moderator",
  },
  {
    key: "admin-finance",
    id: DEMO_OTHER_ACCOUNT_IDS.adminFinance,
    name: "Demo Admin (finance)",
    label: "Admin: finance",
    admin: "finance",
  },
] as const satisfies readonly DemoAccount[];
/** The same list with every optional field visible (the literal type hides fields an entry doesn't have). */
const ACCOUNTS: readonly DemoAccount[] = DEMO_ACCOUNTS;

/** P3-11: Brew & Bloom's referral bonus (gold each side), so the demo shows the invite card and the owner's setting. */
const DEMO_REFERRAL_BONUS = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * P3-11: two friends the demo customer invited to Brew & Bloom. Seed-only people: no credential, they never sign in
 * (so they are not in DEMO_ACCOUNTS and `pnpm demo:credentials` doesn't list them). Ria's referral passed the device
 * screen and waits for her first approved purchase; Sam's was seen on the customer's device and was rejected, with
 * the fraud flag the screen raises. No paid referral is seeded: paying one takes a real approval (request, receipt
 * number, ledger rows), which only the approval engine writes (DECISIONS 6 Dec "P3-11 step D").
 */
export const DEMO_FRIENDS = [
  {
    key: "friend-ria",
    id: DEMO_FRIEND_IDS.ria,
    name: "Ria Shah",
    memberId: fixedMemberId("DEMR23"),
    phone: "+447700900124",
    referralId: "0199d3e0-0000-7000-8000-000000000021",
    verdict: "eligible",
  },
  {
    key: "friend-sam",
    id: DEMO_FRIEND_IDS.sam,
    name: "Sam Lee",
    memberId: fixedMemberId("DEMS24"),
    phone: "+447700900125",
    referralId: "0199d3e0-0000-7000-8000-000000000022",
    verdict: "rejected",
  },
] as const;

/**
 * P4-10 D1: the Market's seed-only sellers (invented people, no credential, never sign in; not in DEMO_ACCOUNTS).
 * Their profile is written here without the 18+ flag: the market seed confirms each through the real age check
 * (`confirmAdult`, design check LOW 9), then lists as them (`src/server/db/demo-market.ts`).
 */
export const DEMO_SELLERS = [
  {
    key: "seller-leo",
    id: DEMO_SELLER_IDS.leo,
    name: "Leo Hart",
    memberId: fixedMemberId("DEMH52"),
  },
  {
    key: "seller-priya",
    id: DEMO_SELLER_IDS.priya,
    name: "Priya Nair",
    memberId: fixedMemberId("DEMJ53"),
  },
  {
    key: "seller-jon",
    id: DEMO_SELLER_IDS.jon,
    name: "Jon Webb",
    memberId: fixedMemberId("DEMK54"),
  },
  {
    key: "seller-nadia",
    id: DEMO_SELLER_IDS.nadia,
    name: "Nadia Ross",
    memberId: fixedMemberId("DEMN55"),
  },
] as const;

const LOCAL_EMAIL_BASE = "demo@mozrewards.test";
const EMAIL_BASE = /^[^\s@+]+@[^\s@+]+\.[^\s@+]+$/;

/**
 * The one inbox every demo address plus-addresses (`DEMO_EMAIL_BASE`). Locally it defaults to an address only
 * Mailpit can receive; staging must name a real inbox the developers control, because the customer signs in
 * by email link and lockout notices are sent to these addresses.
 */
export function demoEmailBase(appEnv: string | undefined, configured: string | undefined): string {
  if (configured === undefined) {
    if (appEnv === "local" || appEnv === "test") return LOCAL_EMAIL_BASE;
    throw new Error(
      "DEMO_EMAIL_BASE is not set: outside local/test the demo accounts need a real inbox (e.g. team@your-domain).",
    );
  }
  if (!EMAIL_BASE.test(configured)) {
    throw new Error("DEMO_EMAIL_BASE must be one plain email address without a + part.");
  }
  return configured;
}

export function demoEmail(base: string, key: string): string {
  const [local, domain] = base.toLowerCase().split("@");
  return `${local ?? ""}+moz-${key}@${domain ?? ""}`;
}

const derive = (key: Buffer, label: string, bytes: number): string =>
  Buffer.from(hkdfSync("sha256", key, "moz-rewards/demo/v1", label, bytes)).toString("base64url");

export type DemoCredential = {
  key: string;
  label: string;
  email: string;
  /** null for the customer: customers have no password (email link / Google). */
  password: string | null;
  /** The raw TOTP secret as Better Auth stores it (before encryption); null for the customer. */
  totpSecret: string | null;
};

/** Every demo account's sign-in details, derived from `key` (the environment's `demo-seed` purpose key). */
export function demoCredentials(key: Buffer, emailBase: string): DemoCredential[] {
  return DEMO_ACCOUNTS.map((account) => {
    const privileged = account.key !== "customer";
    return {
      key: account.key,
      label: account.label,
      email: demoEmail(emailBase, account.key),
      password: privileged ? derive(key, `password:${account.key}`, 18) : null,
      totpSecret: privileged ? derive(key, `totp:${account.key}`, 24) : null,
    };
  });
}

const TOTP_PERIOD_MS = 30_000;

/** RFC 6238 code (SHA-1, 6 digits, 30 s) over the secret's UTF-8 bytes: what Better Auth's verify-totp checks. */
export function totpCode(secret: string, at: number = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / TOTP_PERIOD_MS)));
  const mac = createHmac("sha1", Buffer.from(secret, "utf8")).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes: Buffer): string {
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i < bits.length; i += 5) {
    out += BASE32.charAt(parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2));
  }
  return out;
}

/** The secret as an authenticator app wants it typed in (base32). */
export const totpSetupKey = (secret: string): string => base32(Buffer.from(secret, "utf8"));

/** `otpauth://` URI for an authenticator app (QR code or paste). */
export function totpUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Moz Rewards:${email}`);
  const params = new URLSearchParams({
    secret: totpSetupKey(secret),
    issuer: "Moz Rewards",
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export type DemoSeedConfig = {
  /** `purposeKey("demo-seed")`. */
  key: Buffer;
  emailBase: string;
  /** AUTH_SECRET: Better Auth decrypts stored TOTP secrets with it. */
  authSecret: string;
  /**
   * P4-10 D1: play this week's Brew & Bloom board (default on). Each play waits its real game time (anti-cheat), so
   * tests that aren't about the board turn it off.
   */
  board?: boolean;
  /**
   * P4-10 D2: the demo listings' product photos, through the image pipeline (default: the committed
   * `seed-assets/listings/`). `false` seeds none (integration tests that aren't about the photos).
   */
  listingPhotos?: DemoPhotoOption | false;
};

export type DemoSeedResult = {
  users: number;
  shops: number;
  staff: number;
  admins: number;
  memberships: number;
  /** P1-05: loyalty programme versions. */
  programmes: number;
  /** P3-11: referral rows (the demo customer's two invited friends). */
  referrals: number;
  /** P4-10 D1: the Market's seed-only sellers. */
  sellers: number;
  /** P3-12: monthly recaps (the demo customer's recap for last UK month). */
  recaps: number;
  /** P3-14: Brew & Bloom regulars (seed-only people), feedback, suggestions and announcements. */
  members: number;
  feedback: number;
  suggestions: number;
  announcements: number;
  /** P3-14 step B2: Brew & Bloom's offers published as its demo owner this run, and those left for the next run. */
  offers: number;
  offersSkipped: number;
  /** P4-10 D1: the Market and the week's game board (written after the main transaction). */
  market?: DemoMarketResult;
};

/**
 * Inserts whatever demo rows are missing, in one transaction. A demo email or shop code already used by a
 * non-demo row is a unique violation: the seed stops and changes nothing (never silently skips an account).
 */
/**
 * P3-14 security review LOW 4: the demo seed writes made-up people, consents, inbox rows and offers, so it runs only
 * in local, test and staging (an allowlist, not "anything but production"), and never in the web process.
 */
export function assertDemoSeedRuns(appEnv: string, proc: DbProcess): void {
  if (!["local", "test", "staging"].includes(appEnv))
    throw new Error(`the demo seed runs in local, test and staging only (APP_ENV=${appEnv})`);
  if (proc === "web") throw new Error("the demo seed runs from the worker CLI only");
}

export async function runDemoSeed(
  database: Database,
  config: DemoSeedConfig,
): Promise<DemoSeedResult> {
  assertDemoSeedRuns(env().APP_ENV, dbProcess());
  const credentials = demoCredentials(config.key, config.emailBase);
  // Hashing and encryption happen before the transaction (Argon2 is slow by design).
  const prepared = await Promise.all(
    ACCOUNTS.map(async (account, i) => {
      const credential = credentials[i];
      if (!credential) throw new Error(`no credential for demo account ${account.key}`);
      const { password, totpSecret } = credential;
      return {
        account,
        email: credential.email,
        passwordHash: password === null ? null : await hashPassword(password),
        totp:
          totpSecret === null
            ? null
            : {
                secret: await symmetricEncrypt({ key: config.authSecret, data: totpSecret }),
                // Demo accounts get no backup codes: one secret fewer to share, and the TOTP can be re-derived.
                backupCodes: await symmetricEncrypt({ key: config.authSecret, data: "[]" }),
              },
      };
    }),
  );

  const seeded = await database.transaction(async (tx) => {
    // P3-D close M2: the visits behind the recap, set only when this run writes them (a new Brew & Bloom membership).
    const now = new Date();
    let recapEarnsWritten: Array<{ points: number; at: Date }> | null = null;
    const result: DemoSeedResult = {
      users: 0,
      shops: 0,
      staff: 0,
      admins: 0,
      memberships: 0,
      programmes: 0,
      referrals: 0,
      sellers: 0,
      recaps: 0,
      members: 0,
      feedback: 0,
      suggestions: 0,
      announcements: 0,
      offers: 0,
      offersSkipped: 0,
    };
    // The customer's Brew & Bloom membership when this run makes it (P3-14: the birthday treat goes with it).
    let newCustomerBrewMembership: string | null = null;

    const insertedShops = await tx
      .insert(shops)
      .values(
        DEMO_SHOPS.map((shop) => ({
          ...shop,
          status: "active" as const,
          quickPicks: [...(DEMO_QUICK_PICKS[shop.id] ?? [])],
          socialLinks: { ...(DEMO_SOCIAL_LINKS[shop.id] ?? {}) },
        })),
      )
      .onConflictDoNothing({ target: shops.id })
      .returning({ id: shops.id });
    result.shops = insertedShops.length;
    // A demo shop seeded before it had a place id gets it now (staging kept NULL after P3-14, fix 11 Dec); an id
    // the shop's owner set stays theirs.
    for (const shop of DEMO_SHOPS)
      await tx
        .update(shops)
        .set({ googlePlaceId: shop.googlePlaceId })
        .where(and(eq(shops.id, shop.id), isNull(shops.googlePlaceId)));
    // Demo shops with no social links get the demo ones, so links an owner saved stay theirs, but links an owner
    // cleared (`{}`) come back on the next db:seed (FOLLOWUPS, fix-qa-1212-3 security review).
    for (const shop of DEMO_SHOPS) {
      const links = DEMO_SOCIAL_LINKS[shop.id];
      if (!links) continue;
      await tx
        .update(shops)
        .set({ socialLinks: { ...links } })
        .where(and(eq(shops.id, shop.id), sql`${shops.socialLinks} = '{}'::jsonb`));
    }

    for (const { account, email, passwordHash, totp } of prepared) {
      const [created] = await tx
        .insert(users)
        .values({
          id: account.id,
          name: account.name,
          email,
          emailVerified: true,
          twoFactorEnabled: totp !== null,
        })
        .onConflictDoNothing({ target: users.id })
        .returning({ id: users.id });
      if (created) {
        // Credentials are written only with the user row: a re-run never resets a changed password.
        result.users += 1;
        if (passwordHash !== null) {
          await tx.insert(accounts).values({
            userId: account.id,
            providerId: "credential",
            accountId: account.id,
            password: passwordHash,
          });
        }
        if (totp !== null) {
          await tx.insert(twoFactors).values({ userId: account.id, ...totp, verified: true });
        }
        if (account.memberId) {
          // Complete like a profile made by a join (UK mobile + 13+ declared): the app treats "has a profile"
          // as "profile complete" (DECISIONS 18 Nov, P1-A CR-M2). The number is in Ofcom's drama range. P3-14: a
          // birthday 5 days ahead, so the suggestions inbox holds the treat Demo 4 sends.
          const sealed = sealField(fieldKeyring(), DEMO_PHONE, profilePhoneContext(account.id));
          const birthday = customerBirthday(now);
          await tx.insert(customerProfiles).values({
            userId: account.id,
            fullName: account.name,
            memberId: account.memberId,
            phoneEnc: sealed.ciphertext,
            phoneKeyId: sealed.keyId,
            phoneHash: phoneBlindIndex(DEMO_PHONE),
            isAdultConfirmed: true,
            adultConfirmedAt: new Date(),
            ageDeclaredAt: new Date(),
            birthdayDay: birthday.day,
            birthdayMonth: birthday.month,
          });
        }
      }
      if (account.staff) {
        const rows = await tx
          .insert(shopStaff)
          .values({
            shopId: account.staff.shopId,
            userId: account.id,
            role: account.staff.role,
            perAwardLimit: account.staff.role === "staff" ? 200 : null,
          })
          .onConflictDoNothing()
          .returning({ id: shopStaff.id });
        result.staff += rows.length;
      }
      if (account.admin) {
        const rows = await tx
          .insert(adminMembers)
          .values({ userId: account.id, role: account.admin })
          .onConflictDoNothing()
          .returning({ userId: adminMembers.userId });
        result.admins += rows.length;
      }
      if (account.memberId) {
        // The customer is a member of every demo shop. At Brew & Bloom they hold the DESIGN §15 sample progress
        // (720 of 1,000 gold, 3 ingots filled), at the bakehouse and Pedal & Co. the Molten reference's, so the
        // Wallet has something to show; P1-12 replaces this with real ledger history. P3-14: they joined months
        // ago (Q7: the member card's "since" sits before the recap month), and said yes to Brew & Bloom's offers
        // when they joined (recorded, PECR), so Demo 4's birthday treat reaches them; elsewhere "not asked".
        const rows = await tx
          .insert(memberships)
          .values(
            DEMO_SHOPS.map((shop) => ({
              userId: account.id,
              shopId: shop.id,
              ...DEMO_PROGRESS[shop.id],
              joinedAt: new Date(
                now.getTime() - DEMO_CUSTOMER_JOINED_DAYS[shopKey(shop.id)] * DAY_MS,
              ),
              marketingOptIn: shop.id === BREW ? true : null,
            })),
          )
          .onConflictDoNothing()
          .returning({
            id: memberships.id,
            shopId: memberships.shopId,
            progressGold: memberships.progressGold,
            ingotsCompleted: memberships.ingotsCompleted,
          });
        result.memberships += rows.length;
        // P1-17: an opening balance on the ledger for those counters, so the nightly reconciliation finds the
        // seeded memberships consistent (an `adjustment` with reason "opening": progress + ingots completed before
        // the ledger began; DECISIONS 27 Nov). Only for a new membership (a re-seed keeps the old row and its own).
        // P3-D close M2: at Brew & Bloom part of that progress is last UK month's visits (the recap's source), so
        // the opening there is the rest and the ledger still sums to the counters.
        const recapEarns = demoRecapEarns(now);
        const recapGold = recapEarns.reduce((sum, e) => sum + e.points, 0);
        const opening = rows.filter((m) => m.progressGold > 0);
        if (opening.length > 0) {
          await tx.insert(ledgerEntries).values(
            opening.map((m) => ({
              membershipId: m.id,
              shopId: m.shopId,
              type: "adjustment" as const,
              points: m.shopId === BREW ? m.progressGold - recapGold : m.progressGold,
              idempotencyKey: `opening:${m.id}`,
              ref: { reason: "opening", ingots: m.ingotsCompleted },
            })),
          );
        }
        const brew = rows.find((m) => m.shopId === BREW);
        if (brew) {
          newCustomerBrewMembership = brew.id;
          await recordSeedConsent(tx, {
            membershipId: brew.id,
            userId: account.id,
            shopId: BREW,
            shopName: DEMO_SHOPS[0].name,
            optedIn: true,
          });
          await tx.insert(ledgerEntries).values(
            recapEarns.map((e, i) => ({
              membershipId: brew.id,
              shopId: BREW,
              type: "earn" as const,
              points: e.points,
              idempotencyKey: `demo-visit:${brew.id}:${i + 1}`,
              createdAt: e.at,
            })),
          );
          recapEarnsWritten = recapEarns;
        }
      }
    }
    // P1-05: Brew & Bloom starts on the Café classic template, saved by its demo owner (the shop the demo
    // walks through). The bakehouse and Pedal & Co. carry the Molten reference's ingots and rewards (PD-08; no
    // owner account of their own: `created_by` has no FK, so the demo owner stands in). Patel's and Glow stay
    // "not set up yet".
    const programmes = await tx
      .insert(loyaltyPrograms)
      .values(
        [
          // P3-14: with happy hours (weekday afternoons 2×, Saturday morning 1.5×; no start notice).
          { shopId: BREW, rules: { ...TEMPLATES.cafe.rules, happyHours: DEMO_HAPPY_HOURS } },
          {
            shopId: BAKE,
            rules: {
              ...TEMPLATES.cafe.rules,
              ingotSize: 600,
              mainReward: { text: "Free pastry" },
              milestones: [],
            },
          },
          {
            shopId: PEDAL,
            rules: {
              ...TEMPLATES.retail.rules,
              ingotSize: 2_000,
              mainReward: { text: "Free service" },
            },
          },
        ].map(({ shopId, rules }) => ({
          shopId,
          version: 1,
          ...rules,
          activeFrom: new Date(),
          rewardsFrom: new Date(),
          createdBy: DEMO_OWNER,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: loyaltyPrograms.id });
    result.programmes = programmes.length;
    result.referrals = await seedReferrals(tx, config.emailBase);
    result.sellers = await seedSellers(tx, config.emailBase);
    // P4-08: one fraud flag per rule for the monitor (not counted in the result: flags outlive a reset).
    await seedFraudFlags(tx);
    result.recaps = recapEarnsWritten ? await seedRecap(tx, now, recapEarnsWritten) : 0;
    const customer = ACCOUNTS.find((a) => a.key === "customer");
    if (!customer) throw new Error("demo seed: no customer account");
    const engagement = await seedEngagement(tx, {
      now,
      shops: ENGAGEMENT_SHOPS,
      customerId: customer.id,
      ownerId: DEMO_OWNER,
      emailBase: config.emailBase,
      demoEmail,
      newCustomerBrewMembership,
    });
    return { ...result, ...engagement };
  });
  // After the commit: the offers are written as Brew & Bloom's owner, one transaction each (P3-14 step B2).
  const customer = ACCOUNTS.find((a) => a.key === "customer");
  if (!customer) throw new Error("demo seed: no customer account");
  const offered = await seedDemoOffers(database, {
    now: new Date(),
    brewShopId: BREW,
    customerId: customer.id,
  });
  // P4-10 D1: the Market and this week's game board, as demo people through the real services (after the offers).
  const market = await seedDemoMarket(database, {
    board: config.board ?? true,
    ...(config.listingPhotos === undefined ? {} : { photos: config.listingPhotos }),
  });
  return { ...seeded, ...offered, market };
}

/** P4-10 D1: the sellers' user and profile rows (no membership, no 18+ flag). Returns the users inserted. */
async function seedSellers(tx: SeedTx, emailBase: string): Promise<number> {
  let inserted = 0;
  for (const seller of DEMO_SELLERS) {
    const [created] = await tx
      .insert(users)
      .values({
        id: seller.id,
        name: seller.name,
        email: demoEmail(emailBase, seller.key),
        emailVerified: true,
      })
      .onConflictDoNothing({ target: users.id })
      .returning({ id: users.id });
    if (!created) continue;
    await tx.insert(customerProfiles).values({
      userId: seller.id,
      fullName: seller.name,
      memberId: seller.memberId,
    });
    inserted += 1;
  }
  return inserted;
}

/** The demo shops by their key in the engagement data (P3-14). */
const ENGAGEMENT_SHOPS: Readonly<Record<ShopKey, EngagementShop>> = {
  brew: DEMO_SHOPS[0],
  patel: DEMO_SHOPS[1],
  glow: DEMO_SHOPS[2],
  bake: DEMO_SHOPS[3],
  pedal: DEMO_SHOPS[4],
};

function shopKey(id: string): ShopKey {
  const found = Object.entries(ENGAGEMENT_SHOPS).find(([, shop]) => shop.id === id);
  if (!found) throw new Error(`demo seed: no engagement key for shop ${id}`);
  return found[0] as ShopKey;
}

/**
 * P3-11: referrals on at Brew & Bloom (an owner's later change is kept) and the demo customer's two invited friends
 * (DEMO_FRIENDS). A friend's membership and referral are made only with the friend's user row, so a re-run adds
 * nothing; no ledger row is written, so the integrity check reads the seed clean (tests/integration/integrity.test.ts).
 * Returns the referral rows inserted.
 */
async function seedReferrals(tx: SeedTx, emailBase: string): Promise<number> {
  await tx
    .insert(referralSettings)
    .values({ shopId: BREW, bonusGold: DEMO_REFERRAL_BONUS })
    .onConflictDoNothing();
  const customer = ACCOUNTS.find((a) => a.key === "customer");
  if (!customer) throw new Error("demo seed: no customer account");
  const [referrer] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, customer.id),
        eq(memberships.shopId, BREW),
        isNull(memberships.leftAt),
      ),
    )
    .limit(1);
  // The customer left Brew & Bloom during a demo: nobody to have invited the friends.
  if (!referrer) return 0;
  let inserted = 0;
  for (const [i, friend] of DEMO_FRIENDS.entries()) {
    const [created] = await tx
      .insert(users)
      .values({
        id: friend.id,
        name: friend.name,
        email: demoEmail(emailBase, friend.key),
        emailVerified: true,
      })
      .onConflictDoNothing({ target: users.id })
      .returning({ id: users.id });
    if (!created) continue;
    const sealed = sealField(fieldKeyring(), friend.phone, profilePhoneContext(friend.id));
    await tx.insert(customerProfiles).values({
      userId: friend.id,
      fullName: friend.name,
      memberId: friend.memberId,
      phoneEnc: sealed.ciphertext,
      phoneKeyId: sealed.keyId,
      phoneHash: phoneBlindIndex(friend.phone),
      isAdultConfirmed: true,
      adultConfirmedAt: new Date(),
      ageDeclaredAt: new Date(),
    });
    const joinedAt = new Date(Date.now() - (3 + i) * DAY_MS);
    const [membership] = await tx
      .insert(memberships)
      .values({ userId: friend.id, shopId: BREW, joinedAt })
      .returning({ id: memberships.id });
    if (!membership) throw new Error(`demo seed: no membership for ${friend.key}`);
    const rejected = friend.verdict === "rejected";
    const rows = await tx
      .insert(referrals)
      .values({
        id: friend.referralId,
        shopId: BREW,
        referrerMembershipId: referrer.id,
        refereeMembershipId: membership.id,
        status: friend.verdict,
        screenedAt: new Date(joinedAt.getTime() + 60_000),
        rejectReason: rejected ? "same_device" : null,
        createdAt: joinedAt,
      })
      .onConflictDoNothing()
      .returning({ id: referrals.id });
    inserted += rows.length;
    if (rejected) {
      // The flag the device screen raises (fraud-referral.ts); a reset keeps it (the retention guard), and the
      // re-seeded referral has the same id, so the existing flag still names it.
      await tx
        .insert(fraudFlags)
        .values({
          rule: REFERRAL_FLAG_RULES.sameDevice,
          entity: "referral",
          entityId: friend.referralId,
          details: { shopId: BREW, referralId: friend.referralId, signal: "ip+ua", matches: 1 },
        })
        .onConflictDoNothing({
          target: [fraudFlags.rule, fraudFlags.entity, fraudFlags.entityId],
        });
    }
  }
  return inserted;
}

/** P3-D close M2: the demo customer's visits at Brew & Bloom last UK month (gold per visit), the recap's source. */
const DEMO_RECAP_VISITS = [30, 30, 30, 30, 30, 30] as const;

/**
 * The demo customer's visits last UK month, one every four days from the 2nd at 10:00 UTC (inside the month in every
 * month and zone offset), so the recap job's month (`recapRunMonth`) holds all of them.
 */
function demoRecapEarns(now: Date): Array<{ points: number; at: Date }> {
  const { from } = recapRunMonth(now);
  return DEMO_RECAP_VISITS.map((points, i) => ({
    points,
    at: new Date(from.getTime() + (1 + 4 * i) * 24 * 60 * 60 * 1000 + 10 * 60 * 60 * 1000),
  }));
}

/**
 * P3-12: the demo customer's monthly recap for last UK calendar month (the month the 1st-of-the-month job would have
 * recapped when the seed runs), favourite shop Brew & Bloom, so Me shows the recap card and its Share. P3-D close M2:
 * built with the job's own rule (`buildRecap`) from the visits the seed writes on the ledger (`demoRecapEarns`), so the
 * recap reconciles with the customer's history (no ingot was unlocked last month: the seed writes no rewards). A
 * recap is a snapshot the job writes once and nobody changes. It is written only in the run that writes those visits
 * (a new Brew & Bloom membership), so a re-run adds nothing and never a recap the ledger doesn't back; `--reset`
 * removes it with the profile (cascade) and the next seed writes both again. The weekly owner email needs no seed row: every demo shop is active with `weekly_email` on (the column's
 * default; an owner's later change is kept), so Brew & Bloom's owner gets the Monday mail. Returns the recaps inserted.
 */
async function seedRecap(
  tx: SeedTx,
  now: Date,
  earns: ReadonlyArray<{ points: number; at: Date }>,
): Promise<number> {
  const customer = ACCOUNTS.find((a) => a.key === "customer");
  if (!customer) throw new Error("demo seed: no customer account");
  const brew = DEMO_SHOPS[0];
  const month = recapRunMonth(now).month;
  const recap = buildRecap(month, [
    {
      shopId: brew.id,
      shopName: brew.name,
      visits: earns.length,
      gold: earns.reduce((sum, e) => sum + e.points, 0),
      ingots: 0,
    },
  ]);
  if (!recap) throw new Error("demo seed: no recap built");
  const rows = await tx
    .insert(monthlyRecaps)
    .values({ ...recap, userId: customer.id })
    .onConflictDoNothing({ target: [monthlyRecaps.userId, monthlyRecaps.month] })
    .returning({ id: monthlyRecaps.id });
  return rows.length;
}

/** The listings retention guard's window (migration 0125 `listings_retention_guard`): 30 days after a listing ended. */
const LISTING_RETENTION_DAYS = 30;

export class DemoListingsHeld extends Error {
  constructor(readonly listings: number) {
    super(
      `demo reset refused: ${String(listings)} Market listing(s) by demo people ended less than ` +
        `${String(LISTING_RETENTION_DAYS)} days ago, are still open, or have an open moderation item ` +
        "(the listings retention guard and the moderation queue keep them); nothing was removed",
    );
    this.name = "DemoListingsHeld";
  }
}

/**
 * The people's listings the reset may not delete yet: open or ended within the retention window (the worker may not
 * delete them), or with an open moderation item (D2 security review LOW 5: deleting the listing would leave the
 * item open on a gone listing, past its SLA).
 */
async function heldListingsOf(q: Database | SeedTx, people: readonly string[]): Promise<number> {
  const [row] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(listings)
    .where(
      and(
        inArray(listings.sellerId, [...people]),
        or(
          sql`coalesce(${listings.endedAt}, ${listings.expiresAt}) >= now() - make_interval(days => ${LISTING_RETENTION_DAYS})`,
          sql`EXISTS (SELECT 1 FROM ${moderationItems} m
                       WHERE m.kind = 'listing' AND m.target_id = ${listings.id} AND m.status = 'open')`,
        ),
      ),
    );
  return row?.n ?? 0;
}

/**
 * `--reset`: deletes the demo accounts and shops (and, by cascade, everything that hangs off them). C-99: each demo
 * shop's files go first (receipt PDFs, photos, kits, uploads), then the rows; a storage failure stops the reset
 * with every row still in place, so a re-run finishes it. P4-10 D2 (D1 design check LOW 7 carry): the same for the
 * listing photos of the people it deletes (a listing the demo customer made during a demo): files first, then their
 * listings and upload rows (an upload's owner is ON DELETE RESTRICT), then the people. The Market's sellers stay
 * (DECISIONS 13 Dec "P4-10 step D1" item 2), so their listings keep their photos and the next seed uploads none.
 *
 * D2 security review LOW 3 (no check-then-act gap): one transaction locks the people's rows first (`FOR UPDATE`: a
 * listing, upload or moderation write naming one of them waits on it, since its foreign key check takes `FOR KEY
 * SHARE`), checks what holds the reset, and only then removes files and rows. The files go inside that transaction
 * (DECISIONS 13 Dec "P4-10 D2 fix batch"): a failure after them rolls the rows back and keeps them (the C-99 order),
 * and a re-run finishes it; meanwhile the people wait, which only a demo reset does.
 */
export async function resetDemo(
  database: Database,
  removeFiles: (shopId: string) => Promise<number> = removeShopFiles,
  removePeopleFiles: (
    database: Database | SeedTx,
    userIds: readonly string[],
  ) => Promise<number> = removeListingPhotoFiles,
): Promise<{ users: number; shops: number }> {
  const people = [
    ...DEMO_ACCOUNTS.map((a) => a.id),
    ...DEMO_FRIENDS.map((f) => f.id),
    // P4-10 D1: the Market's sellers stay (DECISIONS 13 Dec "P4-10 D1 reset"): their moderation records are
    // kept 2 years (OSA; `moderation_items_retention_guard`), so deleting them would leave open items and an
    // open appeal on gone listings in the queue, breaching its SLA after every weekly reset. Kept, the next
    // seed finds their listings, decisions and appeal in place and adds nothing.
    ...DEMO_MEMBERS.map((m) => m.id),
  ];
  return database.transaction(async (tx) => {
    // The file removal below holds the transaction open between statements (storage calls only).
    await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '10min'`);
    await tx
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, people))
      .orderBy(users.id)
      .for("update");
    // Before any file goes: the listings retention guard keeps a listing 30 days after it ended (the worker may not
    // delete it), so a demo person's recent listing would fail the row delete after the files were gone. Refused
    // here instead, with everything still in place (DECISIONS 13 Dec "P4-10 step D2").
    const held = await heldListingsOf(tx, people);
    if (held > 0) throw new DemoListingsHeld(held);
    for (const shop of DEMO_SHOPS) await removeFiles(shop.id);
    await removePeopleFiles(tx, people);
    await tx.delete(listings).where(inArray(listings.sellerId, people));
    await tx
      .delete(uploads)
      .where(and(eq(uploads.purpose, "listing"), inArray(uploads.ownerUserId, people)));
    const removedUsers = await tx
      .delete(users)
      .where(inArray(users.id, people))
      .returning({ id: users.id });
    const removedShops = await tx
      .delete(shops)
      .where(
        inArray(
          shops.id,
          DEMO_SHOPS.map((s) => s.id),
        ),
      )
      .returning({ id: shops.id });
    return { users: removedUsers.length, shops: removedShops.length };
  });
}

/**
 * Emails of staff/admin accounts without a verified TOTP (C-07; P2-04): an active team or admin row, or a password
 * credential (only staff and admins have one). Such an account could otherwise sign in half-way. An account whose
 * address has an open, unexpired staff invite is exempt: it is between setting its password and enrolling under
 * that invite (enrolment needs the invite, auth.ts). The seed refuses to finish on staging while any other exists.
 *
 * `excludeLoadSeed` (P2-16 step K, KI-336; security design check 7 Dec, DECISIONS "P2-16 K"): off by default. When on,
 * the P2-16 load seed's staff are left out and counted, but only those with no way to sign in or enrol at all: a load
 * staff id (`loadIdLike("staff")`; real ids are UUIDv7), an `@load.invalid` address, no `accounts` row of any
 * provider, no passkey, no admin row, and team rows in load shops only. Anything else is flagged as before.
 */
export async function privilegedTotpCheck(
  database: Database,
  opts: { excludeLoadSeed?: boolean } = {},
): Promise<{ unprotected: string[]; unprotectedIds: string[]; loadSeedLeftOut: number }> {
  const privileged = sql`(
    EXISTS (SELECT 1 FROM ${shopStaff} WHERE ${shopStaff.userId} = ${users.id} AND ${shopStaff.active})
    OR EXISTS (SELECT 1 FROM ${adminMembers} WHERE ${adminMembers.userId} = ${users.id} AND ${adminMembers.active})
    OR EXISTS (SELECT 1 FROM ${accounts} WHERE ${accounts.userId} = ${users.id} AND ${accounts.providerId} = 'credential')
  )`;
  const openInvite = sql`EXISTS (
    SELECT 1 FROM ${staffInvites}
     WHERE ${staffInvites.email} = lower(${users.email}) AND ${staffInvites.acceptedAt} IS NULL
       AND ${staffInvites.revokedAt} IS NULL AND now() < ${staffInvites.expiresAt}
  )`;
  const loadSeedStaff = sql<boolean>`(
    ${users.id}::text LIKE ${loadIdLike("staff")}
    AND lower(${users.email}) LIKE ${`%@${LOAD_EMAIL_DOMAIN}`}
    AND NOT EXISTS (SELECT 1 FROM ${accounts} WHERE ${accounts.userId} = ${users.id})
    AND NOT EXISTS (SELECT 1 FROM ${passkeys} WHERE ${passkeys.userId} = ${users.id})
    AND NOT EXISTS (SELECT 1 FROM ${adminMembers} WHERE ${adminMembers.userId} = ${users.id})
    AND NOT EXISTS (SELECT 1 FROM ${shopStaff} WHERE ${shopStaff.userId} = ${users.id}
                     AND ${shopStaff.shopId}::text NOT LIKE ${loadIdLike("shop")})
  )`;
  const rows = await database
    .selectDistinct({ id: users.id, email: users.email, loadSeed: loadSeedStaff })
    .from(users)
    .leftJoin(twoFactors, and(eq(twoFactors.userId, users.id), eq(twoFactors.verified, true)))
    .where(
      and(
        privileged,
        or(eq(users.twoFactorEnabled, false), isNull(twoFactors.id)),
        sql`NOT ${openInvite}`,
      ),
    )
    .orderBy(users.email);
  const leftOut = opts.excludeLoadSeed === true ? rows.filter((r) => r.loadSeed) : [];
  const flagged = rows.filter((r) => !leftOut.includes(r));
  return {
    unprotected: flagged.map((r) => r.email),
    // P5-07 (FOLLOWUPS L220): what the seed prints in deploy logs (ids, never emails).
    unprotectedIds: flagged.map((r) => r.id),
    loadSeedLeftOut: leftOut.length,
  };
}

/** {@link privilegedTotpCheck}'s flagged emails, load seed included (the default). */
export async function privilegedWithoutTotp(database: Database): Promise<string[]> {
  return (await privilegedTotpCheck(database)).unprotected;
}
