import { NextResponse } from "next/server";
import { z } from "zod";
import { happyHoursInput } from "@/features/loyalty/happy-hour-input";
import { parseShopId } from "@/lib/brand";
import { normaliseMemberId } from "@/lib/codes";
import { COUNTRY_CODES } from "@/lib/countries";
import { happyHourProblems } from "@/lib/loyalty/happy-hour";
import { CURRENCIES } from "@/lib/money";
import { addDays, londonDate, londonWeekStart } from "@/lib/time";
import { getAuth } from "@/server/auth/auth";
import { beginStaffLogin } from "@/server/auth/staff-login";
import { authScope } from "@/server/authz/scope";
import { fakePushSink } from "@/server/integrations/push";
import { NOTIFICATION_TYPES, type NotificationType } from "@/server/notifications/types";
import { realtimeHub } from "@/server/realtime/process-hub";
import { deliverRealtime } from "@/server/realtime/publish";
import { deleteUserSessions } from "@/server/repos/sessions";
import { MEMBER_QR_LIFETIME_MS, memberQrKeys, signMemberQr } from "@/server/security/member-qr";
import { customerMemberId, runAccountRecoveryJobs } from "@/server/testing/account-recovery";
import { setOverviewFixture } from "@/server/testing/admin-overview";
import { runAdminInviteMail, seedFailedJobs } from "@/server/testing/admin-team";
import { runApplicationJobs, sendPendingApplicationMail } from "@/server/testing/applications";
import { countAuditRows } from "@/server/testing/audit";
import { deliverE2eBroadcast, dropE2eBroadcasts } from "@/server/testing/broadcasts";
import { dropE2eChips } from "@/server/testing/content-settings";
import { makeReadyDsarExport, seedDataComplaint } from "@/server/testing/dsar";
import {
  ACTOR_ROLES,
  ageUserSessions,
  userSessionIps,
  TEST_PASSWORD,
  fakeEmail,
  makeActor,
  makeAdmin,
  makeBreakGlass,
  removeUserPasskeys,
  makeMembership,
  makeProgramme,
  makeOpsSnapshot,
  SAMPLE_PROGRAMME,
  makeShop,
  makeShopHours,
  makeStaff,
  makeUser,
  markSessionMfaVerified,
  expireOpenRequests,
  setCustomerPhone,
  setShopPlan,
  setShopStatus,
  userPointRequests,
} from "@/server/testing/factories";
import { runFeedbackJobs, seedFeedback } from "@/server/testing/feedback";
import { seedFraudFlags } from "@/server/testing/fraud";
import { seedBoardPlayer, setGameRewards } from "@/server/testing/game";
import { makeNfcTag, storeStubKitPdfs } from "@/server/testing/kit";
import {
  confirmMarketAdult,
  presetRevealsToday,
  presetUploadQuotaToday,
  seedMarketListings,
} from "@/server/testing/marketplace";
import { moderateListing, runModerationNoticeJobs } from "@/server/testing/moderation";
import { pushSubscriptionCount, seedInbox } from "@/server/testing/notifications";
import {
  makeFeaturedRoom,
  makeYesterdayDrop,
  runOfferBannerJobs,
  seedOffers,
} from "@/server/testing/offers";
import { runPasswordResetMail } from "@/server/testing/password-reset";
import { relayShopRealtime } from "@/server/testing/realtime";
import { seedRecap, userRewards } from "@/server/testing/recaps";
import { expireLiveRedeemCodes } from "@/server/testing/redemptions";
import { runReferralScreens, setReferralBonus } from "@/server/testing/referrals";
import { closeReviewAccess, refreshReviewContentNow } from "@/server/testing/review";
import { allowReviewHelp } from "@/server/testing/review-help";
import { seedRouteStats } from "@/server/testing/route-stats";
import { forgetStaffResets, runStaffResetMail } from "@/server/testing/staff-second-factor";
import {
  makeSuggestionMember,
  muteMember,
  privateOffersHeld,
  runPrivateOfferJobs,
  runSuggestionJobs,
} from "@/server/testing/suggestions";
import { runTagBatchJobs } from "@/server/testing/tag-batches";
import { testApiAllowed } from "@/server/testing/test-api";
import { processSubmittedUploads } from "@/server/testing/uploads";
import {
  approvedVisit,
  openRequestFrom,
  currentMembership,
  storeStubCustomerExports,
  spendCustomerExports,
  storeStubReceiptPdfs,
} from "@/server/testing/visits";
import { sendWeeklyOwnerEmailNow } from "@/server/testing/weekly-unsubscribe";

/**
 * Test-only seeding API (APP_ENV=test). Lets E2E specs create exactly the data they need and sign in
 * as any role without driving the UI. Returns 404 in every other environment (proved by a test).
 */
const notFound = (): Response => new Response("Not found", { status: 404 });

const gameRewardsInput = z
  .object({
    shopId: z.uuid(),
    enabled: z.boolean(),
    threshold: z.number().int().min(1).max(1_000),
    bonusGold: z.number().int().min(1).max(100),
  })
  .strict();

// P4-08 step G: the fraud monitor's E2E (src/server/testing/fraud.ts, admin-overview.ts).
const fraudFlagsInput = z
  .object({ customerUserId: z.uuid(), shopName: z.string().min(1).max(80) })
  .strict();
const overviewFixtureInput = z.object({ on: z.boolean() }).strict();
// P4-09 step F: one Playwright project's own E2E review chips (src/server/testing/content-settings.ts).
const e2eChipsInput = z.object({ tag: z.string().regex(/^[a-z]{1,12}$/) }).strict();
// P4-09 step H: one sent broadcast to the spec's own shop; one project's own E2E broadcasts dropped
// (src/server/testing/broadcasts.ts). The text rules are the composer's (the hook re-parses it).
const broadcastDeliverInput = z
  .object({
    shopId: z.uuid(),
    title: z.string().min(1).max(240),
    body: z.string().min(1).max(1200),
    showDays: z.number().int().min(1).max(14),
  })
  .strict();

const boardPlayerInput = z
  .object({
    shopId: z.uuid(),
    fullName: z.string().min(1).max(80),
    adult: z.boolean(),
    optIn: z.boolean(),
    score: z.number().int().min(0).max(2_000),
  })
  .strict();

const sessionInput = z
  .object({
    role: z.enum(ACTOR_ROLES),
    shopId: z.uuid().optional(),
    /** P0-12: staff/owner actors can also be staff of this many extra new shops (shop switcher). */
    extraShops: z.number().int().min(0).max(3).optional(),
    /** P1-04: false → a customer with no profile yet (the join sheet asks for it). */
    profile: z.boolean().optional(),
    /** P1-12: a staff actor's per-award limit in gold (default 200); above it an approval goes to the owner. */
    perAwardLimit: z.number().int().min(1).max(100_000).optional(),
    /** P2-03: enrol TOTP first (through Better Auth's own endpoints) and return the secret (export step-up). */
    totp: z.boolean().optional(),
    /** P2-13: an admin actor's `admin_members` row this many days old (recovery approvals need ≥ 7 days). */
    adminAgeDays: z.number().int().min(0).max(400).optional(),
    /** P5-07: false → no passkey at all (an admin owner gets a placeholder one by default; the gate test needs none). */
    passkey: z.boolean().optional(),
  })
  .strict();

type TestCookie = {
  name: string;
  value: string;
  path: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Lax" | "Strict" | "None";
  expires?: number;
};
type TestHelpers = {
  login(opts: { userId: string }): Promise<{ token: string; cookies: TestCookie[] }>;
};

/** A password user with no session: lets E2E drive real sign-in/enrolment flows through the UI. */
const userInput = z
  .object({
    label: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .default("e2e-user"),
    /** Enrol TOTP up front (through Better Auth's own endpoints) and return the secret. */
    totp: z.boolean().default(false),
    /**
     * Wrong-password attempts already made on the account, each from its own address (P0-19): reserved
     * through the real guard and never cleared, so `lockAfter` of them put the account in "needs a check".
     */
    failedSignIns: z.number().int().min(0).max(20).default(0),
    /** Also an admin (owner): admin session rules (2 h) instead of staff ones. */
    admin: z.boolean().default(false),
    /** P5-07: the environment's sealed break-glass owner instead (replaces any earlier one; no passkey). */
    breakGlass: z.boolean().default(false),
  })
  .strict();

/**
 * Turns on TOTP the way the UI does (enable with the password, then verify a code), then drops the setup
 * sessions so the browser starts signed out. Lets specs test the code challenge without re-running the
 * whole enrolment flow first.
 */
async function enrolTotp(userId: string): Promise<string> {
  const helpers = ((await getAuth().$context) as unknown as { test?: TestHelpers }).test;
  if (!helpers) throw new Error("test utilities unavailable");
  const { cookies } = await helpers.login({ userId });
  const headers = new Headers({ cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") });
  const enabled = await getAuth().api.enableTwoFactor({
    body: { password: TEST_PASSWORD },
    headers,
  });
  if (!("totpURI" in enabled)) throw new Error("TOTP enrolment did not return a URI");
  const { TOTP, URI } = await import("otpauth");
  const totp = URI.parse(enabled.totpURI);
  if (!(totp instanceof TOTP)) throw new Error("unexpected OTP type");
  await getAuth().api.verifyTOTP({ body: { code: totp.generate() }, headers });
  await deleteUserSessions(authScope("test API: drop TOTP setup sessions"), userId);
  return totp.secret.base32;
}

/** Moves a user's sessions back in time (role limits, idle expiry) for the P0-19 conformance spec. */
const ageInput = z
  .object({
    userId: z.string().min(1).max(64),
    createdAgoMs: z
      .number()
      .int()
      .min(0)
      .max(400 * 24 * 3600 * 1000)
      .optional(),
    expiresInMs: z
      .number()
      .int()
      .min(-400 * 24 * 3600 * 1000)
      .max(400 * 24 * 3600 * 1000)
      .optional(),
  })
  .strict();

/** Never served by the app: the landing spec fulfils it from a fixture (`page.route`). */
const E2E_COVER_PATH = "/e2e-fixtures/shop-cover.jpg";
const E2E_LOGO_PATH = "/e2e-fixtures/shop-logo.jpg";

/** P1-02: a shop in a given state for the landing page specs, optionally with full details and a member. */
const shopInput = z
  .object({
    status: z.enum(["pending", "active", "expiring", "grace", "restricted", "suspended", "closed"]),
    name: z.string().min(1).max(80).optional(),
    /** DI-02: the shop's country (default GB). */
    country: z.enum(COUNTRY_CODES).optional(),
    /** Address, phone, location, Google Place ID, description and a full week of hours. */
    details: z.boolean().default(false),
    /**
     * DI-03: every day's one window instead of the week's default hours (`closes <= opens` runs overnight), on the
     * shop's own clock. Needs details.
     */
    hours: z
      .object({
        opens: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        closes: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      })
      .strict()
      .optional(),
    /** P1-09: one special closure this many days from today (London), noted "Staff training". Needs details. */
    closureInDays: z.number().int().min(0).max(6).optional(),
    /** A cover at a same-origin path the spec serves with `page.route` (tests/e2e/fixtures/shop-cover.jpg). */
    cover: z.boolean().default(false),
    /** A logo at such a path: unless the spec serves it, it fails to load (P5-14, the Gilded Gate's coin). */
    logo: z.boolean().default(false),
    memberUserId: z.uuid().optional(),
    /** P1-07: the member's counters (Wallet sort order and progress). */
    member: z
      .object({
        purchaseCount: z.number().int().min(0).max(10_000).default(0),
        progressGold: z.number().int().min(0).max(100_000).default(0),
        ingotsCompleted: z.number().int().min(0).max(10_000).default(0),
        lastVisitDaysAgo: z.number().int().min(0).max(3650).optional(),
        /** P1-12: the highest tier reached (stored on the membership, never lowered). */
        tier: z.enum(["bronze", "silver", "gold"]).optional(),
        /** P1-12: a streak of this many weeks whose last week is this week (London). */
        streakWeeks: z.number().int().min(1).max(520).optional(),
        /** P1-C close (code review M2): gold owed from a reversal larger than the progress there was. */
        goldShortfall: z.number().int().min(0).max(100_000).optional(),
        /** P2-03: the member's phone (E.164), sealed and blind-indexed as the join flow stores it. */
        phone: z
          .string()
          .regex(/^\+[1-9]\d{7,14}$/)
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * P1-12: this many approved visits after the membership is made, each a real request approved by the shop's
     * owner through the approvals service (ledger, counters, rewards, receipt). Needs a member and a programme.
     */
    visits: z.number().int().min(0).max(12).default(0),
    /** DI-03: each visit's amount spent, in the shop's minor units (a "per_pound" programme needs one). */
    visitAmountPence: z.number().int().min(1).max(10_000_000).optional(),
    /**
     * P2-A close (code review M1): this many other members ("Member 1"…), each with one open request, Member 1
     * the oldest (asked n minutes ago, the last 1 minute ago).
     */
    openRequests: z.number().int().min(0).max(12).default(0),
    /** P1-15: leave the seeded visits unseen, so the customer's app celebrates the newest (default: seen). */
    celebrate: z.boolean().default(false),
    /**
     * P1-07: a loyalty programme (Café classic template, ingot 1,000 gold), version 1, owned by nobody real.
     * P1-08: "sample" = the DESIGN §15 sample rewards (milestones 25/50 and a mystery at 75).
     */
    programme: z.union([z.boolean(), z.literal("sample"), z.literal("per_pound")]).default(false),
    /** P3-09: the programme's happy hours (windows checked as the editor's save checks them). Needs a programme. */
    happyHours: happyHoursInput.optional(),
    /**
     * P3-09 (journey 7): one other member ("Member 1"…) per entry, each with one open request asked that many
     * minutes ago (the server's `requested_at`), so a spec can approve a request asked in a window that has ended.
     */
    requestsAgoMinutes: z.array(z.number().int().min(1).max(1_380)).max(6).optional(),
    /** P3-11: referrals on with this bonus (gold each side), as the owner's save stores it. */
    referralBonus: z.number().int().min(1).max(1_000).optional(),
    /** P2-02: the approve form's quick-picks (`shops.quick_picks`). */
    quickPicks: z
      .array(
        z
          .object({
            label: z.string().min(1).max(40),
            pricePence: z.number().int().min(1).max(10_000_000).nullable(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
  })
  .strict();

/** P1-10: what the worker's publish job does, for E2E (the E2E server runs no worker). Ids only. */
const realtimePublishInput = z.object({ userId: z.uuid() }).strict();

/** P1-04: move a seeded shop to another state mid-flow (suspended while the join sheet is open). */
const shopStatusInput = z.object({ shopId: z.uuid(), status: shopInput.shape.status }).strict();
/**
 * P2-10 (journey 11): the shop's plan expires `expiresInDays` UK days from today (negative = in the past), which
 * moves its effective state through expiring, grace and restricted against the real clock. The 07:00 job that
 * stores it can't run here (the web process has no worker pool, P0-20); its integration tests cover it.
 */
const shopPlanInput = z
  .object({
    shopId: z.uuid(),
    type: z.enum(["monthly", "lifetime"]).default("monthly"),
    expiresInDays: z.number().int().min(-60).max(400).default(30),
  })
  .strict();

/** P1-11: a user's open request at a shop runs out (what the expiry job does; the E2E server has no worker). */
const expireRequestInput = z.object({ userId: z.uuid(), shopId: z.uuid() }).strict();
/** P1-11: a user's points requests (ids and statuses only). */
const pointRequestsInput = z.object({ userId: z.uuid() }).strict();

/** P2-02: an EXPIRED member-QR token for a member ID (the scanner's "expired" answer; a live one comes from /api/me/member-qr). */
const expiredMemberQrInput = z.object({ memberId: z.string().min(6).max(7) }).strict();

/** P1-16: a shop's live redeem codes moved past their 15 minutes. */
const expireRedeemCodesInput = z.object({ shopId: z.uuid() }).strict();

/** P1-12: what the worker's `pdf:receipt` jobs leave behind for a shop's receipts (stub files; no worker in E2E). */
const receiptPdfsInput = z.object({ shopId: z.uuid() }).strict();
const customerExportsInput = z
  .object({ shopId: z.uuid(), usedUp: z.number().int().min(1).max(10).optional() })
  .strict();
const userIdInput = z.object({ userId: z.uuid() }).strict();
const processUploadsInput = z.union([
  receiptPdfsInput,
  z.object({ ownerUserId: z.uuid() }).strict(),
]);
/** P1-12: deliver the realtime hints a shop's actions queued (the worker's publish job; no worker in E2E). */
const relayRealtimeInput = z.object({ shopId: z.uuid() }).strict();
const seedFeedbackInput = z
  .object({
    shopId: z.uuid(),
    userId: z.uuid(),
    stars: z.number().int().min(1).max(5),
    note: z.string().optional(),
    count: z.number().int().min(1).max(60).default(1),
  })
  .strict();
/**
 * P1-15: one approved visit for an existing member (the owner approves a real request through the service),
 * left unseen so the member's app celebrates it. Its realtime hints wait in the outbox for `relay-realtime`.
 */
const approveVisitInput = z
  .object({
    shopId: z.uuid(),
    userId: z.uuid(),
    amountPence: z.number().int().min(1).max(100_000).optional(),
    items: z.array(z.string().min(1).max(40)).max(10).optional(),
  })
  .strict();

const applicationMailInput = z.object({ email: z.email() }).strict();
/** P2-12: how many audit rows of one action an actor wrote (one `view_as.page` per page view). */
const auditCountInput = z
  .object({
    action: z
      .string()
      .regex(/^[a-z_]+(\.[a-z_]+)*$/)
      .max(64),
    actorId: z.uuid(),
  })
  .strict();
const applicationJobsInput = z.object({ applicationId: z.uuid() }).strict();
/** P2-13 step G3: a ready data export for the account with this email (the worker's result, no worker). */
const dsarReadyInput = z.object({ email: z.email() }).strict();
const dataComplaintInput = z.object({ userId: z.uuid() }).strict();
/** P2-13 step G3b: the worker's `account-recovery-*` jobs queued for this customer's recoveries. */
const recoveryJobsInput = z.object({ userId: z.uuid() }).strict();
/** P2-15: the worker's `email:admin-invite` for the open admin invites to one address (no worker in E2E). */
const adminInviteMailInput = z.object({ email: z.email() }).strict();
/** P5-14: one shop member's two-step resets: the worker's link mail (no worker in E2E), and out of the day's count. */
const staffResetInput = z.object({ email: z.email() }).strict();
/** P5-14: the worker's password link mail for one account (no worker in E2E). */
const passwordResetMailInput = z.object({ email: z.email() }).strict();
/** P2-15: dead letters for the System page (`erased`: the payload an erasure leaves). */
const failedJobsInput = z
  .object({
    jobs: z
      .array(
        z
          .object({
            jobName: z.string().regex(/^[a-z0-9-]{1,60}$/),
            error: z.string().min(1).max(200),
            erased: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict();
/** P2-14: the worker's `pdf:tag-batch` for one batch (tags written, stub sheet; no worker in E2E). */
const tagBatchJobsInput = z.object({ batchId: z.uuid() }).strict();
/** P3-02: review help on with this customer confirmed 18+. */
const reviewHelpInput = z.object({ userId: z.uuid() }).strict();
/** P3-04: yesterday's Daily Drop for the shop, made by its owner through the service (E2E can't move the clock). */
const offerDropYesterdayInput = z.object({ shopId: z.uuid(), userId: z.uuid() }).strict();

/** P3-05: live offers (and a featured slot) for the customer screens. */
const offersInput = z
  .object({
    shopId: z.uuid(),
    offers: z
      .array(
        z
          .object({
            title: z.string().min(1).max(60),
            kind: z.enum(["shop", "daily_drop"]).default("shop"),
            endsInSec: z.number().int().min(1).max(86_400).optional(),
            ageRestricted: z.boolean().default(false),
            featured: z.boolean().default(false),
            privateFor: z.uuid().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict();

/** P3-07: notices in a customer's inbox (sample payloads per type), and their push subscriptions. */
const inboxInput = z
  .object({
    userId: z.uuid(),
    shopId: z.uuid(),
    items: z
      .array(
        z
          .object({
            type: z.enum(
              Object.keys(NOTIFICATION_TYPES) as [NotificationType, ...NotificationType[]],
            ),
            // Fractions allowed: the P5-10 visual spec seeds rows seconds old, so "Today" holds just after midnight.
            minutesAgo: z
              .number()
              .min(0)
              .max(60 * 24 * 25),
            read: z.boolean().default(false),
            // An account notice the app writes without a shop (e.g. `data_export_ready`; P3-14 design L4).
            shopless: z.boolean().default(false),
          })
          .strict(),
      )
      .max(150),
  })
  .strict();
const userOnlyInput = z.object({ userId: z.uuid() }).strict();

type Ctx = { params: Promise<{ action: string }> };
const invalid = (): Response => NextResponse.json({ error: "invalid input" }, { status: 400 });

/** P3-10 (journey 8): a member with a name, birthday, consent answer and visits (`makeSuggestionMember`). */
const suggestionMemberInput = z
  .object({
    shopId: z.uuid(),
    userId: z.uuid().optional(),
    name: z.string().min(1).max(80),
    birthdayInDays: z.number().int().min(0).max(366).nullable(),
    optIn: z.boolean().nullable(),
    joinedDaysAgo: z.number().int().min(0).max(3650),
    lastVisitDaysAgo: z.number().int().min(0).max(3650).nullable(),
  })
  .strict();
const shopUserInput = z.object({ shopId: z.uuid(), userId: z.uuid() }).strict();
/** P3-12: a monthly recap for the customer, as `scheduled:monthly-recap` writes it (`seedRecap`). */
const recapInput = z
  .object({
    userId: z.uuid(),
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    visits: z.number().int().min(1).max(1000),
    gold: z.number().int().min(0).max(1_000_000),
    ingots: z.number().int().min(0).max(1000),
    favouriteShopName: z.string().min(1).max(120),
  })
  .strict();

/** P4-01 step G: a seller and their listings (the Market's E2E). */
const revealsPresetInput = z
  .object({ userId: z.uuid(), count: z.number().int().min(0).max(20) })
  .strict();

const uploadQuotaPresetInput = z
  .object({ userId: z.uuid(), files: z.number().int().min(0).max(30) })
  .strict();

const marketListingsInput = z
  .object({
    sellerName: z.string().min(1).max(80),
    sellerUserId: z.uuid().optional(),
    listings: z
      .array(
        z
          .object({
            title: z.string().min(1).max(70),
            description: z.string().min(1).max(1000).optional(),
            pricePence: z.number().int().min(0).max(10_000_000),
            /** DI-03: the listing's currency (default GBP); `pricePence` is in its minor units. */
            currency: z.enum(CURRENCIES).optional(),
            category: z.string().min(1).max(40),
            district: z.enum(["NW1", "E14", "LE1"]).optional(),
            status: z.enum(["active", "pending_review", "sold", "ended"]).optional(),
            business: z
              .object({ name: z.string().min(1).max(80), address: z.string().min(1).max(200) })
              .strict()
              .optional(),
            phone: z
              .string()
              .regex(/^\+44\d{10}$/)
              .optional(),
            phoneHidden: z.boolean().optional(),
            photos: z.number().int().min(1).max(5).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict();

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  if (!testApiAllowed(req)) return notFound();
  const { action } = await ctx.params;
  const body: unknown = await req.json().catch(() => null);
  switch (action) {
    case "session":
      return createSession(body);
    case "realtime-publish": {
      const parsed = realtimePublishInput.safeParse(body);
      if (!parsed.success) return invalid();
      const receivers = await deliverRealtime({
        targets: [{ kind: "user", id: parsed.data.userId }],
        event: { type: "notification", data: {} },
      });
      return NextResponse.json({ receivers });
    }
    case "expire-request": {
      const parsed = expireRequestInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { userId, shopId } = parsed.data;
      const ids = await expireOpenRequests(userId, shopId);
      // What the worker's publish job would do with the expiry's outbox row.
      for (const requestId of ids) {
        await deliverRealtime({
          targets: [{ kind: "user", id: userId }],
          event: { type: "request_decided", data: { requestId, shopId, outcome: "expired" } },
        });
      }
      return NextResponse.json({ expired: ids.length });
    }
    case "expire-redeem-codes": {
      const parsed = expireRedeemCodesInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ expired: await expireLiveRedeemCodes(parsed.data.shopId) });
    }
    case "receipt-pdfs": {
      const parsed = receiptPdfsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ stored: await storeStubReceiptPdfs(parsed.data.shopId) });
    }
    case "kit-pdfs": {
      // P2-06: the worker's `pdf:kit` files for the shop (stub files at the real keys; no worker in E2E).
      const parsed = receiptPdfsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ stored: await storeStubKitPdfs(parsed.data.shopId) });
    }
    case "nfc-tag": {
      // P2-06: a tag for the shop, as admin support issues one (P2-14 builds that page).
      const parsed = receiptPdfsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await makeNfcTag(parsed.data.shopId));
    }
    case "application-mail": {
      // P2-08: the worker's `email:application-received` for the email's newest application (no worker in E2E).
      const parsed = applicationMailInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ sent: await sendPendingApplicationMail(parsed.data.email) });
    }
    case "application-jobs": {
      // P2-09: the worker's activation/rejection jobs (mails, invoice PDF stub) for one application (no worker).
      const parsed = applicationJobsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ ran: await runApplicationJobs(parsed.data.applicationId) });
    }
    case "tag-batch-jobs": {
      // P2-14: the worker's `pdf:tag-batch` for one batch (the job's own code, a stub sheet; no worker in E2E).
      const parsed = tagBatchJobsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ written: await runTagBatchJobs(parsed.data.batchId) });
    }
    case "offer-banner-jobs": {
      // P3-04: the worker's `images:offer-banner` for the shop's rendered banners (a stub raster; no worker in E2E).
      const parsed = receiptPdfsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ results: await runOfferBannerJobs(parsed.data.shopId) });
    }
    case "review-help": {
      const parsed = reviewHelpInput.safeParse(body);
      if (!parsed.success) return invalid();
      await allowReviewHelp(parsed.data.userId);
      return NextResponse.json({ ok: true });
    }
    case "offer-drop-yesterday": {
      const parsed = offerDropYesterdayInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await makeYesterdayDrop(parsed.data.shopId, parsed.data.userId));
    }
    case "featured-room": {
      // P3-13: room under the max-3 rule for one booking through the admin page (featured-slots.spec).
      const parsed = z
        .object({ hours: z.number().int().min(1).max(24) })
        .strict()
        .safeParse(body);
      if (!parsed.success) return invalid();
      await makeFeaturedRoom(parsed.data.hours);
      return NextResponse.json({ ok: true });
    }
    case "offers": {
      const parsed = offersInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ ids: await seedOffers(parsed.data.shopId, parsed.data.offers) });
    }
    case "market-adult": {
      // P4-01 step G2: the spec's customer confirmed 18+ (P4-03 builds the confirmation itself).
      const parsed = userIdInput.safeParse(body);
      if (!parsed.success) return invalid();
      await confirmMarketAdult(parsed.data.userId);
      return NextResponse.json({ ok: true });
    }
    case "market-reveals-preset": {
      // P4-03: today's reveals already used, so the spec meets the 6th-reveal check or the 21st-reveal limit.
      const parsed = revealsPresetInput.safeParse(body);
      if (!parsed.success) return invalid();
      await presetRevealsToday(parsed.data.userId, parsed.data.count);
      return NextResponse.json({ ok: true });
    }
    case "market-upload-quota": {
      // P4-02: today's photo uploads already used, so the spec's next photo meets the daily quota.
      const parsed = uploadQuotaPresetInput.safeParse(body);
      if (!parsed.success) return invalid();
      await presetUploadQuotaToday(parsed.data.userId, parsed.data.files);
      return NextResponse.json({ ok: true });
    }
    case "moderation-decide": {
      // P4-04 step E: a moderator removes, warns or suspends on a listing (the queue's UI is step F).
      const parsed = z
        .object({
          listingId: z.uuid(),
          action: z.enum(["remove", "warn", "suspend"]),
          reason: z.string().min(3).max(500),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await moderateListing(parsed.data));
    }
    case "moderation-notice-jobs": {
      // P4-04 step F: the worker's moderation notices for one seller's decided items (no worker in E2E).
      const parsed = z.object({ sellerUserId: z.uuid() }).strict().safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({
        notified: await runModerationNoticeJobs(parsed.data.sellerUserId),
      });
    }
    case "market-listings": {
      const parsed = marketListingsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await seedMarketListings(parsed.data));
    }
    case "process-uploads": {
      // P2-05: the worker's `images:process` for the shop's submitted uploads (no worker in E2E); P4-01 step G2:
      // or a customer's listing photos.
      const parsed = processUploadsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ results: await processSubmittedUploads(parsed.data) });
    }
    case "dsar-ready-export": {
      // P2-13 step G3: a ready DSAR export + the emailed link's token for the account (no worker or system pool).
      const parsed = dsarReadyInput.safeParse(body);
      if (!parsed.success) return invalid();
      const made = await makeReadyDsarExport(parsed.data.email);
      return made
        ? NextResponse.json(made)
        : NextResponse.json({ error: "no user" }, { status: 404 });
    }
    case "data-complaint": {
      // P5-01 (C-314): one open complaint for the account, for the admin route table (portal-pages).
      const parsed = dataComplaintInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await seedDataComplaint(parsed.data.userId));
    }
    case "account-recovery-jobs": {
      // P2-13 step G3b: the worker's recovery mails and notices for one customer's requests (no worker or system pool).
      const parsed = recoveryJobsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ ran: await runAccountRecoveryJobs(parsed.data.userId) });
    }
    case "admin-invite-mail": {
      // P2-15 step F: the worker's `email:admin-invite` for one address's invites (no worker or system pool).
      const parsed = adminInviteMailInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ sent: await runAdminInviteMail(parsed.data.email) });
    }
    case "staff-reset-mail": {
      const parsed = staffResetInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ sent: await runStaffResetMail(parsed.data.email) });
    }
    case "password-reset-mail": {
      const parsed = passwordResetMailInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ sent: await runPasswordResetMail(parsed.data.email) });
    }
    case "staff-reset-forget": {
      const parsed = staffResetInput.safeParse(body);
      if (!parsed.success) return invalid();
      await forgetStaffResets(parsed.data.email);
      return NextResponse.json({ ok: true });
    }
    case "failed-jobs": {
      // P2-15 step F: dead letters to retry and discard on the System page.
      const parsed = failedJobsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ ids: await seedFailedJobs(parsed.data.jobs) });
    }
    case "customer-exports": {
      // P2-03: the worker's export result for the shop's pending exports (no worker or system pool in E2E).
      // P4-10: `{ shopId, usedUp }` instead writes that many failed exports (the daily limit without TOTP rounds).
      const parsed = customerExportsInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { shopId, usedUp } = parsed.data;
      return NextResponse.json({
        written:
          usedUp === undefined
            ? await storeStubCustomerExports(shopId)
            : await spendCustomerExports(shopId, usedUp),
      });
    }
    case "relay-realtime": {
      const parsed = relayRealtimeInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ delivered: await relayShopRealtime(parsed.data.shopId) });
    }
    case "suggestion-member": {
      const parsed = suggestionMemberInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await makeSuggestionMember(parsed.data));
    }
    case "suggestion-jobs": {
      // P3-10: the 06:00 / 06:30 suggestion runs for one shop (the jobs' own SQL as moz_worker; no worker in E2E).
      const parsed = relayRealtimeInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await runSuggestionJobs(parsed.data.shopId));
    }
    case "private-offer-jobs": {
      // P3-10: the worker's `notifications:private-offer` for the shop's queued sends (no worker in E2E).
      const parsed = relayRealtimeInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ sent: await runPrivateOfferJobs(parsed.data.shopId) });
    }
    case "referral-screens": {
      // P3-11: the worker's device screen for the shop's queued referrals, clean verdict (no worker in E2E).
      const parsed = relayRealtimeInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ screened: await runReferralScreens(parsed.data.shopId) });
    }
    case "weekly-owner-email": {
      // Weekly email one-click unsubscribe: the weekly owner email for one shop, sent now to Mailpit (no worker in E2E).
      const parsed = receiptPdfsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await sendWeeklyOwnerEmailNow(parsed.data.shopId));
    }
    case "monthly-recap": {
      const parsed = recapInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ month: await seedRecap(parsed.data) });
    }
    case "user-rewards": {
      // P3-12: the subjects of the customer's reward and ingot share cards.
      const parsed = userOnlyInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ rewards: await userRewards(parsed.data.userId) });
    }
    case "game-rewards": {
      // P4-07: a shop's Stack the Gold reward settings, as the owner's save stores them.
      const parsed = gameRewardsInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { shopId, ...settings } = parsed.data;
      await setGameRewards(shopId, settings);
      return NextResponse.json({ ok: true });
    }
    case "fraud-flags": {
      // P4-08: a shop, the customer's real approved visit and games, and five flags about them (two action_failed).
      const parsed = fraudFlagsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await seedFraudFlags(parsed.data));
    }
    case "overview-fixture": {
      // P4-08: fixed Overview numbers for the admin_owner @visual snapshot (60 s; `on: false` clears them).
      const parsed = overviewFixtureInput.safeParse(body);
      if (!parsed.success) return invalid();
      await setOverviewFixture(parsed.data.on);
      return NextResponse.json({ ok: true });
    }
    case "content-chips-drop": {
      // P4-09: drop this project's `Test chip <tag> …` entries (active or retired) from `review_chips`.
      const parsed = e2eChipsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await dropE2eChips(parsed.data.tag));
    }
    case "broadcast-deliver": {
      // P4-09: a sent broadcast delivered to this one shop only (banner, team inbox, pushes) via deliverToShops.
      const parsed = broadcastDeliverInput.safeParse(body);
      const shopId = parsed.success ? parseShopId(parsed.data.shopId) : null;
      if (!parsed.success || !shopId) return invalid();
      const delivered = await deliverE2eBroadcast({ ...parsed.data, shopId });
      return delivered ? NextResponse.json(delivered) : invalid();
    }
    case "broadcasts-drop": {
      // P4-09: drop this project's `Test broadcast <tag> …` rows (any status), so none holds the 5-waiting cap.
      const parsed = e2eChipsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json(await dropE2eBroadcasts(parsed.data.tag));
    }
    case "game-board-player": {
      // P4-07: another customer of the shop with a scored game this week (on the board when opted in).
      const parsed = boardPlayerInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { shopId, ...player } = parsed.data;
      return NextResponse.json(await seedBoardPlayer(shopId, player));
    }
    case "mute-member": {
      const parsed = shopUserInput.safeParse(body);
      if (!parsed.success) return invalid();
      await muteMember(parsed.data.shopId, parsed.data.userId);
      return NextResponse.json({ ok: true });
    }
    case "private-offers-held": {
      const parsed = shopUserInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({
        count: await privateOffersHeld(parsed.data.shopId, parsed.data.userId),
      });
    }
    case "inbox": {
      const parsed = inboxInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { userId, shopId, items } = parsed.data;
      return NextResponse.json({ ids: await seedInbox(userId, shopId, items) });
    }
    case "push-subscription-count": {
      const parsed = userOnlyInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ count: await pushSubscriptionCount(parsed.data.userId) });
    }
    case "feedback-jobs": {
      const parsed = relayRealtimeInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ ran: await runFeedbackJobs(parsed.data.shopId) });
    }
    case "feedback": {
      const parsed = seedFeedbackInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { shopId, userId, ...row } = parsed.data;
      const membership = await currentMembership(shopId, userId);
      if (!membership) return invalid();
      return NextResponse.json({ ids: await seedFeedback(membership.id, shopId, row) });
    }
    case "approve-visit": {
      const parsed = approveVisitInput.safeParse(body);
      if (!parsed.success) return invalid();
      const { shopId, userId, amountPence, items } = parsed.data;
      const membership = await currentMembership(shopId, userId);
      if (!membership) return invalid();
      const approved = await approvedVisit(membership, {
        ...(amountPence === undefined ? {} : { amountPence }),
        ...(items === undefined ? {} : { items }),
      });
      return NextResponse.json({
        requestId: approved.requestId,
        receiptNumber: approved.receiptNumber,
        gold: approved.gold,
      });
    }
    case "expired-member-qr": {
      const parsed = expiredMemberQrInput.safeParse(body);
      const memberId = parsed.success ? normaliseMemberId(parsed.data.memberId) : null;
      if (!memberId) return invalid();
      const { token } = signMemberQr(
        memberId,
        Date.now() - MEMBER_QR_LIFETIME_MS - 60_000,
        memberQrKeys(),
      );
      return NextResponse.json({ token });
    }
    case "point-requests": {
      const parsed = pointRequestsInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({ requests: await userPointRequests(parsed.data.userId) });
    }
    case "user": {
      const parsed = userInput.safeParse(body ?? {});
      if (!parsed.success) return invalid();
      const user = await makeUser({
        email: fakeEmail(parsed.data.label),
        name: "Test Staff",
        password: TEST_PASSWORD,
      });
      // Break-glass: TOTP first, as the CLI does at creation; once sealed, the web API refuses a 2FA change (E2 MED-2).
      const totpFirst = parsed.data.breakGlass && parsed.data.totp;
      let totpSecret = totpFirst ? await enrolTotp(user.id) : undefined;
      if (parsed.data.breakGlass) await makeBreakGlass(user.id);
      else if (parsed.data.admin) await makeAdmin(user.id, "owner");
      if (parsed.data.totp && !totpFirst) totpSecret = await enrolTotp(user.id);
      for (let i = 0; i < parsed.data.failedSignIns; i++) {
        // TEST-NET-2 addresses: distinct sources, so no single account + IP pair is locked.
        const seeded = await beginStaffLogin({
          email: user.email,
          ip: `198.51.100.${String(i + 1)}`,
        });
        if (!seeded.ok) throw new Error(`seeding failed sign-ins: ${seeded.code}`);
      }
      return NextResponse.json({
        userId: user.id,
        email: user.email,
        password: TEST_PASSWORD,
        ...(totpSecret ? { totpSecret } : {}),
      });
    }
    case "age-sessions": {
      const parsed = ageInput.safeParse(body);
      if (!parsed.success) return invalid();
      await ageUserSessions(parsed.data.userId, parsed.data);
      return NextResponse.json({ ok: true });
    }
    case "shop": {
      const parsed = shopInput.safeParse(body);
      if (!parsed.success) return invalid();
      const {
        status,
        name,
        country,
        details,
        hours,
        cover,
        logo,
        memberUserId,
        member,
        programme,
        closureInDays,
        visits,
        visitAmountPence,
        celebrate,
        quickPicks,
        openRequests,
        happyHours,
        requestsAgoMinutes = [],
        referralBonus,
      } = parsed.data;
      if (visits > 0 && (!memberUserId || !programme)) return invalid();
      if (hours && !details) return invalid();
      if ((openRequests > 0 || requestsAgoMinutes.length > 0) && !programme) return invalid();
      if (happyHours && (!programme || happyHourProblems(happyHours.windows).length > 0))
        return invalid();
      const shop = await makeShop({
        status,
        ...(name ? { name } : {}),
        ...(country ? { country } : {}),
        ...(cover ? { coverUrl: E2E_COVER_PATH } : {}),
        ...(logo ? { logoUrl: E2E_LOGO_PATH } : {}),
        ...(quickPicks ? { quickPicks } : {}),
        ...(details && country && country !== "GB"
          ? // DI-03: a shop outside the UK gets an address there (a Riyadh one for every demo country is enough).
            {
              description: "Small-batch coffee, fresh bakes and a warm welcome on King Fahd Road.",
              addressLine1: "King Fahd Road",
              town: "Riyadh",
              postcode: "12271",
              phone: "+966112345678",
              location: { lng: 46.6753, lat: 24.7136 },
              googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
            }
          : details
            ? {
                description:
                  "Small-batch coffee, fresh bakes and a warm welcome on the high street.",
                addressLine1: "12 High Street",
                town: "Shoreditch",
                postcode: "E1 6AN",
                phone: "+442071234567",
                location: { lng: -0.0754, lat: 51.5245 },
                googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
              }
            : {}),
      });
      if (details) {
        await makeShopHours(
          shop.id,
          [1, 2, 3, 4, 5, 6, 7].map((weekday) =>
            hours
              ? { weekday, ...hours }
              : {
                  weekday,
                  opens: weekday === 7 ? "10:00" : "07:30",
                  closes: weekday >= 5 ? "23:00" : "18:00",
                },
          ),
          closureInDays === undefined
            ? []
            : [{ date: addDays(londonDate(new Date()), closureInDays), note: "Staff training" }],
        );
      }
      if (programme) {
        await makeProgramme(shop.id, 1_000, {
          ...(programme === "sample"
            ? SAMPLE_PROGRAMME
            : // P2-02: 2 gold per £1 spent (the live gold preview follows the amount).
              programme === "per_pound"
              ? { earnMode: "per_pound" as const, earnRate: 2 }
              : {}),
          ...(happyHours ? { happyHours } : {}),
        });
      }
      if (referralBonus !== undefined) await setReferralBonus(shop.id, referralBonus);
      let membershipId: string | undefined;
      if (memberUserId) {
        const { lastVisitDaysAgo, streakWeeks, phone, ...counters } = member ?? {};
        if (phone) await setCustomerPhone(memberUserId, phone);
        const membership = await makeMembership(memberUserId, shop.id, {
          ...counters,
          ...(lastVisitDaysAgo === undefined
            ? {}
            : { lastVisitAt: new Date(Date.now() - lastVisitDaysAgo * 24 * 60 * 60 * 1000) }),
          ...(streakWeeks === undefined
            ? {}
            : { streakWeeks, streakLastWeekStart: londonWeekStart(new Date()) }),
        });
        membershipId = membership.id;
        for (let i = 0; i < visits; i += 1)
          await approvedVisit(membership, {
            seen: !celebrate,
            ...(visitAmountPence === undefined ? {} : { amountPence: visitAmountPence }),
          });
      }
      for (let i = 1; i <= openRequests; i += 1)
        await openRequestFrom(shop.id, `Member ${String(i)}`, (openRequests - i + 1) * 60_000);
      for (const [i, ago] of requestsAgoMinutes.entries())
        await openRequestFrom(shop.id, `Member ${String(openRequests + i + 1)}`, ago * 60_000);
      return NextResponse.json({ shopId: shop.id, shopCode: shop.shopCode, membershipId });
    }
    case "shop-status": {
      const parsed = shopStatusInput.safeParse(body);
      const shopId = parsed.success ? parseShopId(parsed.data.shopId) : null;
      if (!parsed.success || !shopId) return invalid();
      await setShopStatus(shopId, parsed.data.status);
      return NextResponse.json({ ok: true });
    }
    case "audit-count": {
      const parsed = auditCountInput.safeParse(body);
      if (!parsed.success) return invalid();
      return NextResponse.json({
        count: await countAuditRows(parsed.data.action, parsed.data.actorId),
      });
    }
    case "shop-plan": {
      const parsed = shopPlanInput.safeParse(body);
      const shopId = parsed.success ? parseShopId(parsed.data.shopId) : null;
      if (!parsed.success || !shopId) return invalid();
      const { type, expiresInDays } = parsed.data;
      const expiresOn = addDays(londonDate(new Date()), expiresInDays);
      await setShopPlan(shopId, type === "lifetime" ? { type } : { type, expiresOn });
      return NextResponse.json({ expiresOn: type === "lifetime" ? null : expiresOn });
    }
    case "ops-snapshot": {
      // P0-13: a sample health snapshot for the System page (the E2E server runs no worker).
      const snapshot = await makeOpsSnapshot();
      return NextResponse.json({ takenAt: snapshot.takenAt });
    }
    case "route-stats":
      // P5-12 (C-305): a few access-log lines through the real ingest (the E2E server runs no worker).
      return NextResponse.json(await seedRouteStats());
    case "review-content":
      // W7 part 5: the review shop's offers, stamps and Drop, as the health tick keeps them (no worker in E2E).
      await refreshReviewContentNow();
      return NextResponse.json({ ok: true });
    case "review-close":
      await closeReviewAccess();
      return NextResponse.json({ ok: true });
    case "reset-fakes":
      fakePushSink.reset();
      return NextResponse.json({ ok: true });
    default:
      return notFound();
  }
}

/**
 * GET /api/test/push → payloads recorded by the fake push sink.
 * GET /api/test/runtime → how the running server was built (P0-14 production parity): NODE_ENV and
 * Better Auth's *resolved* limiter setting. A request burst can't prove the limiter is off locally
 * (TRUSTED_PROXY=none disables Better Auth's IP tracking, which also no-ops its limiter), so the E2E
 * spec reads the value the library actually resolved.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  if (!testApiAllowed(req)) return notFound();
  const { action } = await ctx.params;
  switch (action) {
    case "push":
      return NextResponse.json(fakePushSink.list());
    case "realtime-stats":
      // P1-10: this server process's open streams (leak checks over real sockets).
      return NextResponse.json({
        ...realtimeHub().stats(),
        forUser: realtimeHub().streamsFor(new URL(req.url).searchParams.get("userId") ?? ""),
      });
    case "sessions": {
      // ?userId= → the client IPs recorded on that user's sessions (P0-19 conformance).
      const userId = new URL(req.url).searchParams.get("userId") ?? "";
      if (!userId || userId.length > 64) return invalid();
      return NextResponse.json({ ips: await userSessionIps(userId) });
    }
    case "runtime": {
      const context = (await getAuth().$context) as unknown as {
        rateLimit?: { enabled?: unknown };
      };
      return NextResponse.json({
        nodeEnv: process.env.NODE_ENV,
        betterAuthRateLimitEnabled: context.rateLimit?.enabled ?? null,
      });
    }
    default:
      return notFound();
  }
}

/**
 * Every other method is a plain 404 too, in every environment (A-QA-9): left unexported, Next would answer
 * 405 (and OPTIONS 204 with an Allow header), which reveals that the route exists. HEAD follows GET.
 */
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;

async function createSession(body: unknown): Promise<Response> {
  const parsed = sessionInput.safeParse(body);
  if (!parsed.success) return invalid();

  const actor = await makeActor(parsed.data.role, {
    ...(parsed.data.shopId ? { shopId: parsed.data.shopId } : {}),
    ...(parsed.data.profile === false ? { profile: false } : {}),
    ...(parsed.data.perAwardLimit === undefined
      ? {}
      : { perAwardLimit: parsed.data.perAwardLimit }),
    ...(parsed.data.adminAgeDays === undefined ? {} : { adminAgeDays: parsed.data.adminAgeDays }),
  });
  if (parsed.data.passkey === false) await removeUserPasskeys(actor.user.id);
  const extraShopIds: string[] = [];
  for (let i = 0; i < (parsed.data.extraShops ?? 0); i++) {
    const shop = await makeShop({ name: `Second Shop ${String(i + 1)}` });
    await makeStaff(shop.id, actor.user.id, "staff");
    extraShopIds.push(shop.id);
  }
  // Before the session: enrolment drops the user's setup sessions.
  const totpSecret =
    parsed.data.totp && parsed.data.role !== "customer"
      ? await enrolTotp(actor.user.id)
      : undefined;
  const helpers = ((await getAuth().$context) as unknown as { test?: TestHelpers }).test;
  if (!helpers) return NextResponse.json({ error: "test utilities unavailable" }, { status: 500 });

  const login = await helpers.login({ userId: actor.user.id });
  // Staff/admin sessions must be MFA-verified, exactly like a real TOTP sign-in.
  if (parsed.data.role !== "customer") await markSessionMfaVerified(login.token);

  const res = NextResponse.json({
    userId: actor.user.id,
    email: actor.user.email,
    shopId: actor.shopId,
    shopCode: actor.shopCode,
    role: parsed.data.role,
    extraShopIds,
    ...(totpSecret ? { totpSecret, password: TEST_PASSWORD } : {}),
    // P2-13: the customer's member ID (what they read out to support for an account recovery).
    ...(parsed.data.role === "customer" ? { memberId: await customerMemberId(actor.user.id) } : {}),
  });
  for (const c of login.cookies) {
    res.cookies.set(c.name, c.value, {
      path: c.path,
      httpOnly: c.httpOnly ?? true,
      secure: c.secure ?? false,
      sameSite: (c.sameSite ?? "Lax").toLowerCase() as "lax" | "strict" | "none",
      // Better Auth's test cookie uses Playwright's convention: `expires` in seconds since the epoch.
      ...(c.expires ? { expires: new Date(c.expires * 1000) } : {}),
    });
  }
  return res;
}
