import "server-only";
import { createHash } from "node:crypto";
import type * as schema from "@/server/db/schema";
import type { PgTable } from "drizzle-orm/pg-core";

/**
 * TEMPORARY (T-34, removed after P6-01). The move plan of the tool that takes the UK demo shops from staging to
 * production (fu-B-p601tool; docs/plans/fu-B-p601tool.md §3): what happens to every table, and to every column of a
 * table the import writes. Data only: `transform.ts` applies it, the repo (steps C and D) runs it.
 *
 * `plan.test.ts` compares it with the schema and the migrations: a new table, column, foreign key or erasure rule
 * fails there until it is decided here.
 */
type Schema = typeof schema;
export type TableKey = {
  [K in keyof Schema]: Schema[K] extends PgTable ? K : never;
}[keyof Schema];

/** Runs on staging, while the row is read: what it returns is what enters the archive. */
export type ExportTransform =
  | "blank"
  | "openPhone"
  | "marketingChoice"
  | "movedUser"
  | "movedUpload"
  | "erasedEmail"
  | "erasedAt";
/** Runs on production, on the archived row. */
export type ImportTransform =
  | "sealPhone"
  | "phoneKeyId"
  | "phoneHash"
  | "photoUrl"
  | "rewardExpiry"
  | "randomHash"
  | "inactive";

/** One column. Exactly one of `copy`, `set`, `omit`, `sql`, `given` or a transform; all but `copy` need a `why`. */
export type Cell = {
  /** The source value as it is. */
  readonly copy?: true;
  /** Always this value (Postgres text; null = NULL). */
  readonly set?: string | null;
  /** Left out of the INSERT: the column's default, its trigger or its generation makes it. */
  readonly omit?: true;
  /** An SQL expression the importer writes in the INSERT. */
  readonly sql?: string;
  /** Fresh rows only: the importer gives the value (`why` says which). */
  readonly given?: true;
  readonly export?: ExportTransform;
  readonly import?: ImportTransform;
  /** Written by an UPDATE after the inserts, never by the INSERT: the import role's only UPDATE rights. */
  readonly update?: true;
  readonly why?: string;
};

type Columns = Readonly<Record<string, Cell>>;

/**
 * Whose row it is, and what is left of it for someone who must not move (already erased, seeded, `--exclude-user`),
 * as `customer_erase` leaves it: `skip` = no row, `keep` = moves unchanged (pseudonymous), or the cells that differ.
 */
export type Person = {
  /** The columns that name the person (a user id, a membership id, or the applicant's address). */
  readonly columns: readonly string[];
  readonly excluded: "skip" | "keep" | Columns;
};

export type MoveRule = {
  readonly how: "move";
  readonly why: string;
  /** Which of the named shops' rows. */
  readonly rows: string;
  readonly person: Person | "none";
  readonly columns: Columns;
};
/** Rows the importer makes itself; staging's rows, if any, stay there. */
export type FreshRule = {
  readonly how: "fresh";
  readonly why: string;
  readonly rows: string;
  readonly columns: Columns;
};
export type SkipRule = { readonly how: "skip"; readonly why: string };
export type WrittenRule = MoveRule | FreshRule;
export type TableRule = WrittenRule | SkipRule;

export const isWritten = (r: TableRule): r is WrittenRule => r.how !== "skip";

/** The column name in the database (the schema's `casing: "snake_case"`). */
export const snake = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The consent record of a "no" or "off" that was given on staging (its own wording version, so it stays traceable). */
const REFUSAL_TEXT =
  "Carried over from the Moz Rewards demo: this person had said no, or switched this off, before their shop moved.";
export const CARRIED_REFUSAL = {
  version: "shop-import-1",
  text: REFUSAL_TEXT,
  hash: createHash("sha256").update(REFUSAL_TEXT, "utf8").digest("hex"),
} as const;

const copied = <K extends string>(...keys: K[]): Record<K, { readonly copy: true }> =>
  Object.fromEntries(keys.map((k) => [k, { copy: true }])) as Record<K, { readonly copy: true }>;
const copyBecause = (why: string) => ({ copy: true, why }) as const;
const set = <V extends string | null>(value: V, why: string) => ({ set: value, why }) as const;
const omit = (why: string) => ({ omit: true, why }) as const;
const given = (why: string) => ({ given: true, why }) as const;
const skip = (why: string) => ({ how: "skip", why }) as const;

const MOVED_USER = { export: "movedUser", why: "null when that person isn't moved" } as const;
const ACTOR = copyBecause("who acted: a bare id without a foreign key, pseudonymous");
const NOT_APPROVED_ONLY = "never set on an approved request";
const CREDENTIAL = skip("a credential or token: nobody's sign-in moves (plan §5)");
const PLATFORM = skip("the platform team's own data: staging's admins get nothing on production");
const BILLING = skip("£0.01 demo records; production's invoice numbers are gapless and legal");
const RECORD = skip(
  "staging's own record: it stays there; the audit log is what outlives it (plan §8)",
);
const REMADE = skip("bound to staging's keys, origin or sessions, or made again by a job");
const MESSAGE = skip("message or claim history: the guards accept it only live");
const FREE_TEXT = skip("free text about people, not in the client's list (Q3)");
const MARKET = skip("Marketplace: people's, not shops', and its rules are drafts (T-24)");
const GAME = skip("free play: paid game rewards are off");
const FRAUD = skip(
  "hashed with staging's keys, or short-lived counters; an open flag stops the move",
);
const TAGS = skip("printed with staging's address: new kit from production");
const STATE = skip("the environment's own state");

export const MOVE_PLAN = {
  // ── Moved ───────────────────────────────────────────────────────────────────────────────────────────────────
  users: {
    how: "move",
    why: "members and team: the parent of everything about a person",
    rows: "everyone with a membership or a team row at a named shop",
    person: {
      columns: ["id"],
      excluded: {
        name: set("Former member", "as customer_erase"),
        email: { export: "erasedEmail", why: "as customer_erase" },
        emailVerified: set("false", "as customer_erase"),
        image: set(null, "as customer_erase"),
        twoFactorEnabled: set("false", "as customer_erase"),
        lastSignInAt: set(null, "nothing about them that a tombstone doesn't need"),
        erasedAt: { export: "erasedAt", why: "when they were erased, else the time of the export" },
      },
    },
    columns: {
      ...copied("id", "name", "email", "emailVerified", "erasedAt", "createdAt", "updatedAt"),
      image: set(null, "a Google photo address: set again at their next sign-in"),
      twoFactorEnabled: set("false", "the authenticator stays on staging; enrolled again"),
      blockedAt: set(null, "a blocked person stops the export or is left out"),
      lastSignInAt: copyBecause("the inactivity review counts from it"),
      inactiveFlaggedAt: set(null, "staging's review flag; the job decides again"),
    },
  },
  customerProfiles: {
    how: "move",
    why: "name, member ID, phone and the 18+ answer",
    rows: "of the moved users",
    person: {
      columns: ["userId"],
      excluded: {
        fullName: set("Former member", "as customer_erase"),
        phoneEnc: set(null, "as customer_erase"),
        phoneKeyId: set(null, "as customer_erase"),
        phoneHash: set(null, "as customer_erase"),
        birthdayDay: set(null, "as customer_erase"),
        birthdayMonth: set(null, "as customer_erase"),
        soundOn: set(null, "as customer_erase"),
        reduceMotion: set(null, "as customer_erase"),
        isAdultConfirmed: set("false", "as customer_erase"),
        adultConfirmedAt: set(null, "as customer_erase"),
        ageDeclaredAt: set(null, "as customer_erase"),
        termsVersion: copyBecause("customer_erase keeps it: names nobody"),
        termsAgreedAt: copyBecause("customer_erase keeps it: names nobody"),
        erasedAt: { export: "erasedAt", why: "when they were erased, else the time of the export" },
      },
    },
    columns: {
      ...copied("userId", "fullName", "memberId", "soundOn", "reduceMotion"),
      ...copied("isAdultConfirmed", "adultConfirmedAt", "ageDeclaredAt", "erasedAt"),
      ...copied("termsVersion", "termsAgreedAt"),
      ...copied("createdAt", "updatedAt"),
      phoneEnc: {
        export: "openPhone",
        import: "sealPhone",
        why: "each environment has its own key; plain only in memory and inside the sealed archive",
      },
      phoneKeyId: { export: "blank", import: "phoneKeyId", why: "names production's key" },
      phoneHash: { export: "blank", import: "phoneHash", why: "made with production's index key" },
      birthdayDay: set(null, "given for a demo's treats; people can enter it again (Q2)"),
      birthdayMonth: set(null, "given for a demo's treats; people can enter it again (Q2)"),
    },
  },
  ageRefusals: {
    how: "move",
    why: "child protection: an under-18 answer must not be forgotten",
    rows: "of the moved users",
    person: { columns: ["userId"], excluded: "skip" },
    columns: copied("userId", "refusedAt"),
  },
  shops: {
    how: "move",
    why: "the shop itself, its profile and settings",
    rows: "the named shops, UK only",
    person: "none",
    columns: {
      ...copied("id", "slug", "shopCode", "name", "tradingName", "category", "description"),
      ...copied("addressLine1", "addressLine2", "town", "postcode", "country", "location"),
      ...copied("googlePlaceId", "phone", "vatNumber", "quickPicks", "socialLinks"),
      ...copied("notifyRequests", "notifyOwnerApprovals", "notifyFeedback", "weeklyEmail"),
      ...copied("createdAt", "updatedAt"),
      logoUploadId: {
        export: "movedUpload",
        update: true,
        why: "the upload row needs the shop first",
      },
      coverUploadId: {
        export: "movedUpload",
        update: true,
        why: "the upload row needs the shop first",
      },
      logoUrl: {
        export: "blank",
        import: "photoUrl",
        update: true,
        why: "production's CDN address, from the upload's storage key",
      },
      coverUrl: {
        export: "blank",
        import: "photoUrl",
        update: true,
        why: "production's CDN address, from the upload's storage key",
      },
      status: set("active", "suspended on staging by the freeze; the plan job derives the rest"),
      closedAt: set(null, "a closed shop is refused"),
      archivedAt: set(null, "a closed shop is refused"),
      weeklyEmailEnabledAt: omit("the trigger empties it; old unsubscribe links are staging's"),
    },
  },
  uploads: {
    how: "move",
    why: "the photos in use",
    rows: "ready ones in use: logo, cover, gallery, a reward picture, a moved offer's banner",
    person: "none",
    columns: {
      ...copied("id", "shopId", "purpose", "contentType", "size", "status", "expiresAt", "etag"),
      ...copied("submittedAt", "processedAt", "variants", "renderSpec", "attachedAt"),
      ...copied("releasedAt", "createdAt", "updatedAt"),
      ownerUserId: set(null, "only a Marketplace photo has one"),
      requestedBy: MOVED_USER,
      reason: set(null, "a ready upload has none"),
      discardedAt: set(null, "a ready upload has none"),
    },
  },
  shopGallery: {
    how: "move",
    why: "set-up: the gallery",
    rows: "all of the shop's",
    person: "none",
    columns: copied("id", "shopId", "uploadId", "position", "createdAt", "updatedAt"),
  },
  shopHours: {
    how: "move",
    why: "set-up: opening hours",
    rows: "all of the shop's",
    person: "none",
    columns: copied("id", "shopId", "weekday", "opens", "closes", "createdAt", "updatedAt"),
  },
  shopClosures: {
    how: "move",
    why: "set-up: closed days",
    rows: "all of the shop's",
    person: "none",
    columns: copied("id", "shopId", "date", "note", "createdAt", "updatedAt"),
  },
  suggestionSettings: {
    how: "move",
    why: "set-up: birthday and win-back templates",
    rows: "the shop's",
    person: "none",
    columns: {
      ...copied("shopId", "winbackDays", "createdAt", "updatedAt"),
      ...copied("birthdayTitle", "birthdayDescription", "birthdayTerms", "birthdayValidDays"),
      ...copied("winbackTitle", "winbackDescription", "winbackTerms", "winbackValidDays"),
    },
  },
  referralSettings: {
    how: "move",
    why: "set-up: the referral bonus",
    rows: "the shop's",
    person: "none",
    columns: copied("shopId", "bonusGold", "createdAt", "updatedAt"),
  },
  plans: {
    how: "move",
    why: "without a plan the shop can't work",
    rows: "the shop's",
    person: "none",
    columns: {
      ...copied("shopId", "type", "startsOn", "expiresOn", "expirySetOn"),
      ...copied("createdAt", "updatedAt"),
    },
  },
  planReminders: {
    how: "move",
    why: "stops a second reminder for the same date",
    rows: "all of the shop's",
    person: "none",
    columns: copied("shopId", "expiresOn", "daysBefore", "sentAt"),
  },
  applications: {
    how: "move",
    why: "the owner-invite screen reads it, and it holds the Shop Terms version accepted",
    rows: "the shop's one approved application",
    person: { columns: ["email"], excluded: "skip" },
    columns: {
      ...copied("id", "country", "email", "businessName", "plan", "payload", "submissionId"),
      ...copied("status", "termsAcceptedAt", "termsVersion", "dedupeUntil", "shopId"),
      ...copied("reviewedAt", "createdAt", "updatedAt"),
      confirmationSentAt: copyBecause("the confirmation mail went out; it must not go again"),
      reviewedBy: set(null, "a staging admin, who isn't moved"),
      rejectionReason: set(null, "an approved application has none"),
    },
  },
  shopStaff: {
    how: "move",
    why: "the team, without access",
    rows: "all of the shop's, former members too",
    person: { columns: ["userId"], excluded: "skip" },
    columns: {
      ...copied("id", "shopId", "userId", "role", "perAwardLimit", "createdAt", "updatedAt"),
      canRevealPhone: set("false", "the owner grants it again with the invite"),
      canManageOffers: set("false", "a re-activation resets it anyway (0065)"),
      active: {
        import: "inactive",
        why: "travels to pick the owner to invite; the import grants no access, accepting an invite does",
      },
      invitedBy: MOVED_USER,
    },
  },
  loyaltyPrograms: {
    how: "move",
    why: "rewards and ledger rows refer to versions",
    rows: "every version of the shop's",
    person: "none",
    columns: {
      ...copied("id", "shopId", "version", "earnMode", "earnRate", "ingotSize", "mainReward"),
      ...copied("mainRewardUploadId", "milestones", "streak", "tiers", "expiryMonths"),
      ...copied("rewardValidDays", "happyHours", "activeFrom", "rewardsFrom"),
      ...copied("createdAt", "updatedAt"),
      createdBy: ACTOR,
    },
  },
  offers: {
    how: "move",
    why: "the owner's current offers, to publish again",
    rows: "drafts, and live ones not yet over; never a private offer (its targets don't move)",
    person: "none",
    columns: {
      ...copied("id", "shopId", "kind", "title", "description", "terms", "bannerUploadId"),
      ...copied("startsAt", "endsAt", "audience", "audienceSegment", "ageRestricted"),
      ...copied("claimsPerCustomer", "stockLimit", "notify", "createdAt", "updatedAt"),
      status: set("draft", "offers_guard takes new offers only; a draft tells nobody"),
      localDate: omit("generated from starts_at"),
      claimedCount: set("0", "claims don't move"),
      endedAt: set(null, "a draft has none"),
      removedAt: set(null, "a draft has none"),
      removedReason: set(null, "a draft has none"),
      createdBy: MOVED_USER,
    },
  },
  memberships: {
    how: "move",
    why: "members and their points",
    rows: "all of the shop's, those who left too",
    person: {
      columns: ["userId"],
      excluded: { marketingOptIn: set(null, "no consent record is made for them") },
    },
    columns: {
      ...copied("id", "userId", "shopId", "joinedAt", "muted", "leftAt", "purchaseCount"),
      ...copied("lastVisitAt", "progressGold", "ingotsCompleted", "ingotStartedAt"),
      ...copied("milestonesReached", "goldShortfall", "tier", "streakWeeks"),
      ...copied("streakLastWeekStart", "createdAt", "updatedAt"),
      marketingOptIn: {
        export: "marketingChoice",
        why: "a demo's yes is asked again; a no stays a no, with a fresh consent record",
      },
    },
  },
  pointRequests: {
    how: "move",
    why: "receipts and the ledger refer to them",
    rows: "approved only",
    person: { columns: ["userId", "membershipId"], excluded: "keep" },
    columns: {
      ...copied("id", "membershipId", "userId", "shopId", "status", "requestedAt"),
      ...copied("clientRequestedAt", "decidedAt", "remindedAt", "amountPence", "items"),
      ...copied("awardGold", "routedAt", "source", "progressBefore", "progressAfter"),
      ...copied("ingotSize", "createdAt", "updatedAt"),
      idempotencyKey: copyBecause("a random id of one tap, no secret"),
      seenAt: copyBecause("a celebration already shown isn't shown again"),
      decidedBy: ACTOR,
      routedBy: ACTOR,
      rejectReason: set(null, NOT_APPROVED_ONLY),
      rejectNote: set(null, NOT_APPROVED_ONLY),
    },
  },
  receipts: {
    how: "move",
    why: "the members' receipts; the numbers must stay gapless",
    rows: "all of the shop's",
    person: { columns: ["membershipId"], excluded: "keep" },
    columns: {
      ...copied("id", "shopId", "membershipId", "requestId", "number", "data", "createdAt"),
      pdfKey: set(null, "rendered again from `data` at the first download"),
      photoUploadId: set(null, "till photos aren't needed"),
      createdBy: ACTOR,
    },
  },
  ledgerEntries: {
    how: "move",
    why: "the points: every movement of gold",
    rows: "all rows of the moved memberships",
    person: { columns: ["membershipId"], excluded: "keep" },
    columns: {
      ...copied("id", "membershipId", "shopId", "type", "points", "programVersion"),
      ...copied("requestId", "receiptId", "ref", "createdAt"),
      idempotencyKey: copyBecause("made of the request's or receipt's id, no secret"),
      createdBy: ACTOR,
      txId: omit("a staging id could match a later production transaction and open a guard"),
    },
  },
  rewards: {
    how: "move",
    why: "unlocked rewards, open and redeemed",
    rows: "all of the shop's",
    person: { columns: ["membershipId"], excluded: "keep" },
    columns: {
      ...copied("id", "membershipId", "shopId", "kind", "label", "ingotNumber"),
      ...copied("milestonePercent", "rewardsVersion", "isMystery", "requestId"),
      ...copied("unlockedAt", "redeemedAt"),
      expiresAt: {
        import: "rewardExpiry",
        update: true,
        why: "the insert trigger recalculates it; an open one also gets the suspended time (C-109)",
      },
    },
  },
  redemptionCodes: {
    how: "move",
    why: "the history behind a redeemed reward",
    rows: "confirmed reward codes only",
    person: { columns: ["membershipId"], excluded: "keep" },
    columns: {
      ...copied("id", "shopId", "membershipId", "rewardId", "status", "expiresAt"),
      ...copied("confirmedAt", "createdAt"),
      offerClaimId: set(null, "a reward's code has none; claims don't move"),
      codeHash: { export: "blank", import: "randomHash", why: "staging's hash means nothing here" },
      voidedAt: set(null, "a confirmed code has none"),
      voidReason: set(null, "a confirmed code has none"),
      confirmedBy: ACTOR,
      confirmTxId: {
        sql: "txid_current()",
        why: "a staging id could match a later production transaction and open a guard",
      },
    },
  },
  referralCodes: {
    how: "move",
    why: "links that members already shared keep working",
    rows: "all of the shop's",
    person: { columns: ["membershipId"], excluded: "skip" },
    columns: copied("id", "shopId", "membershipId", "code", "createdAt"),
  },
  referrals: {
    how: "move",
    why: "a pending invite still pays",
    rows: "all of the shop's",
    person: { columns: ["referrerMembershipId", "refereeMembershipId"], excluded: "keep" },
    columns: {
      ...copied("id", "shopId", "referrerMembershipId", "refereeMembershipId", "status"),
      ...copied("screenedAt", "rejectReason", "refereeGold", "referrerGold", "referrerOutcome"),
      ...copied("requestId", "receiptId", "decidedAt", "createdAt", "updatedAt"),
      decidedBy: ACTOR,
    },
  },
  pointsExpiryWarnings: {
    how: "move",
    why: "no warning is sent twice, and the notice period counts from it",
    rows: "of the moved memberships",
    person: { columns: ["membershipId"], excluded: "keep" },
    columns: copied("id", "membershipId", "expiresAt", "daysBefore", "sentAt"),
  },
  notificationPreferences: {
    how: "move",
    why: "a missing row means all on, which would undo an opt-out",
    rows: "of the moved users, only with a category off",
    person: { columns: ["userId"], excluded: "skip" },
    columns: copied("userId", "offers", "rewards", "reminders", "createdAt", "updatedAt"),
  },

  // ── Written fresh ───────────────────────────────────────────────────────────────────────────────────────────
  shopReceiptCounters: {
    how: "fresh",
    why: "the guard starts it at 1 and moves it by 1, each number with its receipt",
    rows: "one per shop with receipts",
    columns: {
      shopId: given("the moved shop"),
      lastNumber: {
        set: "1",
        update: true,
        why: "starts at 1; the importer then adds 1 up to the last receipt",
      },
    },
  },
  marketingConsents: {
    how: "fresh",
    why: "a carried no needs its record from the same transaction (0020); old dates can't be kept",
    rows: "one per moved membership whose marketing_opt_in is false",
    columns: {
      id: given("a new id"),
      membershipId: given("the moved membership"),
      userId: given("the membership's user (the trigger writes it again)"),
      shopId: given("the membership's shop (the trigger writes it again)"),
      optedIn: set("false", "only refusals are carried"),
      source: set("settings", "the closest of the fixed sources; the wording version says carried"),
      wordingVersion: set(CARRIED_REFUSAL.version, "the carried refusal's own version"),
      wordingHash: set(CARRIED_REFUSAL.hash, "the hash of the carried refusal's text"),
      actorId: set(null, "the tool, not a person"),
      createdAt: omit("the trigger stamps now()"),
    },
  },
  notificationCategoryConsents: {
    how: "fresh",
    why: "a category that is off needs its record from the same transaction (0099)",
    rows: "one per category that is off in a moved preference row",
    columns: {
      id: given("a new id"),
      userId: given("the moved user"),
      category: given("the category that is off"),
      enabled: set("false", "only opt-outs are carried"),
      wordingVersion: set(CARRIED_REFUSAL.version, "the carried refusal's own version"),
      wordingHash: set(CARRIED_REFUSAL.hash, "the hash of the carried refusal's text"),
      actorId: set(null, "the tool, not a person"),
      createdAt: omit("the trigger stamps now()"),
    },
  },
  staffInvites: {
    how: "fresh",
    why: "the owner's way in: an admin re-sends it, which mints the real token",
    rows: "one owner invite per shop",
    columns: {
      id: given("a new id"),
      shopId: given("the moved shop"),
      email: given("the longest-serving active owner's address"),
      role: set("owner", "the owner invites the rest of the team"),
      kind: omit("the default, join"),
      targetUserId: omit("only a two-step reset names one"),
      perAwardLimit: set(null, "owners have none"),
      canRevealPhone: omit("off by default; owners always may"),
      tokenHash: given("the hash of random bytes nobody has: it can't be used"),
      expiresAt: { sql: "now() + interval '7 days'", why: "as at an activation" },
      invitedBy: set(null, "no admin has sent it yet"),
      sendCount: omit("the default"),
      enrolledUserId: omit("nobody has enrolled"),
      enrolledSessionId: omit("nobody has enrolled"),
      enrolledAt: omit("nobody has enrolled"),
      credentialUserId: omit("nobody has enrolled"),
      sweptAt: omit("not swept"),
      acceptedAt: omit("not accepted"),
      acceptedBy: omit("not accepted"),
      revokedAt: omit("not revoked"),
      revokedBy: omit("not revoked"),
      createdAt: omit("the default, now()"),
      updatedAt: omit("the default, now()"),
    },
  },
  auditLogs: {
    how: "fresh",
    why: "production records the import; staging's own log stays there (plan §8)",
    rows: "one shop.import row per shop",
    columns: {
      id: given("a new id"),
      actorId: set(null, "the tool, not a person"),
      actorRole: set("system", "run from the host"),
      action: set("shop.import", "in the audit catalogue from step D"),
      entity: set("shop", "the moved shop"),
      entityId: given("the shop's id"),
      meta: given("counts and the archive's digest"),
      ipHash: set(null, "no request behind it"),
      at: omit("the default, now()"),
    },
  },

  // ── Skipped ─────────────────────────────────────────────────────────────────────────────────────────────────
  accounts: CREDENTIAL,
  twoFactors: CREDENTIAL,
  passkeys: CREDENTIAL,
  sessions: CREDENTIAL,
  verifications: CREDENTIAL,
  accountRecoveries: CREDENTIAL,
  passwordResets: CREDENTIAL,
  adminMembers: PLATFORM,
  adminInvites: PLATFORM,
  adminTasks: PLATFORM,
  adminViewSessions: PLATFORM,
  applicationNotes: PLATFORM,
  broadcasts: PLATFORM,
  broadcastShops: PLATFORM,
  payments: BILLING,
  invoices: BILLING,
  invoiceCounter: BILLING,
  invoiceSettings: BILLING,
  planPrices: BILLING,
  shopTaxNumbers: BILLING,
  creditNotes: BILLING,
  creditNoteCounter: BILLING,
  auditExportBatches: RECORD,
  phoneReveals: RECORD,
  customerExports: RECORD,
  accountBlocks: RECORD,
  shopSuspensions: RECORD,
  dataRequests: RECORD,
  dataComplaints: RECORD,
  erasureNotices: RECORD,
  pushSubscriptions: REMADE,
  pushDeliveries: REMADE,
  marketingPushLedger: REMADE,
  notifications: REMADE,
  weeklyOwnerEmails: REMADE,
  monthlyRecaps: REMADE,
  suggestions: REMADE,
  topSpenderSnapshots: REMADE,
  announcements: MESSAGE,
  shopNotices: MESSAGE,
  offerNotices: MESSAGE,
  happyHourNotices: MESSAGE,
  offerClaims: MESSAGE,
  savedOffers: MESSAGE,
  privateOffers: MESSAGE,
  privateOfferTargets: MESSAGE,
  privateOfferFlags: MESSAGE,
  featuredSlots: MESSAGE,
  feedback: FREE_TEXT,
  feedbackReplies: FREE_TEXT,
  memberNotes: FREE_TEXT,
  listings: MARKET,
  listingPhotos: MARKET,
  listingReveals: MARKET,
  marketplaceSellers: MARKET,
  marketplaceSuspensions: MARKET,
  sellerStrikes: MARKET,
  userBlocks: MARKET,
  moderationActions: MARKET,
  moderationAppeals: MARKET,
  moderationItems: MARKET,
  moderationReports: MARKET,
  moderationSnapshots: MARKET,
  gameProfiles: GAME,
  gameSessions: GAME,
  gameRewardSettings: GAME,
  gamePlatformSettings: GAME,
  fraudFlags: FRAUD,
  fraudAwardEvents: FRAUD,
  fraudCursors: FRAUD,
  fraudCustomerDays: FRAUD,
  fraudShopAwardDays: FRAUD,
  fraudStaffCustomerWeeks: FRAUD,
  deviceSignals: FRAUD,
  nfcTags: TAGS,
  nfcTagBatches: TAGS,
  contentSettings: STATE,
  featureFlags: STATE,
  jobCursors: STATE,
  jobHeartbeats: STATE,
  opsSnapshot: STATE,
  integrityIssues: STATE,
  outbox: STATE,
  failedJobs: STATE,
} as const satisfies Readonly<Record<TableKey, TableRule>>;

type KeysOf<How extends TableRule["how"]> = {
  [K in TableKey]: (typeof MOVE_PLAN)[K]["how"] extends How ? K : never;
}[TableKey];
export type MovedKey = KeysOf<"move">;
export type FreshKey = KeysOf<"fresh">;

/** Parents before children; a consent record after the row it belongs to. */
export const INSERT_ORDER: readonly (MovedKey | FreshKey)[] = [
  "users",
  "customerProfiles",
  "ageRefusals",
  "shops",
  "uploads",
  "shopGallery",
  "shopHours",
  "shopClosures",
  "suggestionSettings",
  "referralSettings",
  "plans",
  "planReminders",
  "applications",
  "shopStaff",
  "loyaltyPrograms",
  "offers",
  "memberships",
  "marketingConsents",
  "pointRequests",
  "receipts",
  "shopReceiptCounters",
  "ledgerEntries",
  "rewards",
  "redemptionCodes",
  "referralCodes",
  "referrals",
  "pointsExpiryWarnings",
  "notificationPreferences",
  "notificationCategoryConsents",
  "staffInvites",
  "auditLogs",
];

/** Database table → the only columns the import role may UPDATE (step D compares the role's SQL with this). */
export function updateRights(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const key of INSERT_ORDER) {
    const columns: Columns = MOVE_PLAN[key].columns;
    const names = Object.entries(columns).flatMap(([c, cell]) => (cell.update ? [snake(c)] : []));
    if (names.length > 0) out[snake(key)] = names.sort();
  }
  return out;
}
