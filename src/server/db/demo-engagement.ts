import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { MemberId } from "@/lib/brand";
import { normaliseMemberId } from "@/lib/codes";
import { contentSettingValue } from "@/lib/content-settings";
import { chipsById } from "@/lib/feedback";
import { newId } from "@/lib/id";
import type { HappyHours } from "@/lib/loyalty/happy-hour";
import { MARKETING_CONSENT_VERSION, marketingConsentText } from "@/lib/marketing-consent";
import { DEFAULT_TEMPLATES, birthdayExpiresAt, winbackCycle } from "@/lib/suggestions";
import { addDays, londonDate } from "@/lib/time";
import { type UploadVariant, variantPrefixOf } from "@/lib/uploads";
import { ownerScopeForDemoSeed, type ShopScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { processImage } from "@/server/images/process";
import { storage, storageConfigured } from "@/server/integrations/storage";
import { transaction, withScope } from "@/server/repos/_base";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { recordAudit } from "@/server/services/audit";
import { createOffer } from "@/server/services/offers";
import { sendPrivateOffer } from "@/server/services/private-offers";
import {
  announcements,
  contentSettings,
  customerProfiles,
  feedback,
  feedbackReplies,
  ledgerEntries,
  marketingConsents,
  memberships,
  notifications,
  offers,
  shopNotices,
  suggestions,
  uploads,
  users,
} from "./schema";
import type { Database } from "./client";

/**
 * P3-14: the engagement data P3's Demo 4 script and the phase gate show (docs/phases/P3.md P3-14, DEMO_GUIDE "Demo 4
 * data"): Brew & Bloom regulars who opted in, opted out, never answered or muted the shop, their feedback at every star
 * rating (one with the shop's reply), an open birthday treat and win-back in the suggestions inbox, happy hours, and
 * one sent announcement. Brew & Bloom's offers come after the main transaction, written as its demo owner through the
 * offer service (`seedDemoOffers`, step B2 below): moz_worker may not write `offers` (0103, C-301).
 *
 * Same rules as the rest of the demo seed (`demo-seed.ts`): fixed ids, ON CONFLICT DO NOTHING, and rows that hang off
 * a person or an announcement are written only in the run that creates it, so a re-run adds nothing; `--reset`
 * deletes the shops and people (cascade) and the next run writes everything again. The people are invented, their
 * mobiles are in Ofcom's drama range, and none of them can sign in (no credential).
 *
 * COMPLIANCE §1: no suggestion reaches a member within 14 days of their feedback (the customer, who gets the birthday
 * treat, left none; the win-back member left none), and the reply to the 2-star feedback offers nothing.
 */

export type SeedTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const daysAgo = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

function memberIdOf(value: string): MemberId {
  const out = normaliseMemberId(value);
  if (out === null) throw new Error(`demo seed: invalid member id ${value}`);
  return out;
}

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

/** The demo shops the engagement data uses, by key (ids and names from `DEMO_SHOPS`). */
export type ShopKey = "brew" | "patel" | "glow" | "bake" | "pedal";
export type EngagementShop = { id: string; name: string };

export type EngagementContext = {
  now: Date;
  shops: Readonly<Record<ShopKey, EngagementShop>>;
  customerId: string;
  /** Brew & Bloom's demo owner: the author of its announcement and reply. */
  ownerId: string;
  emailBase: string;
  demoEmail: (base: string, key: string) => string;
  /** The customer's Brew & Bloom membership when this run created it (the birthday treat goes with it), else null. */
  newCustomerBrewMembership: string | null;
};

export type EngagementResult = {
  members: number;
  feedback: number;
  suggestions: number;
  announcements: number;
};

/** Q7 (P3-D close QA): the customer joined each shop months ago, not at seed time (before every ledger row). */
export const DEMO_CUSTOMER_JOINED_DAYS: Readonly<Record<ShopKey, number>> = {
  brew: 240,
  bake: 180,
  pedal: 120,
  patel: 60,
  glow: 35,
};

/**
 * The customer's birthday: 5 days after the seed (UK date), so the suggestions inbox (7 days ahead) holds the treat
 * Demo 4 step 4 sends. The weekly reset moves it with the seed.
 */
export function customerBirthday(now: Date): { cycle: string; day: number; month: number } {
  const cycle = addDays(londonDate(now), 5);
  const [, month, day] = cycle.split("-").map(Number) as [number, number, number];
  return { cycle, day, month };
}

/**
 * A Google place id of the right shape (`validatePlaceId`) that names no real place, so "Post on Google" shows in
 * Demo 4 step 1. Google opens its own "place not found" page: never a real business's reviews (DECISIONS 7 Dec).
 */
export const DEMO_BREW_PLACE_ID = "ChIJDemoBrewAndBloomCafeNotReal";

/** Brew & Bloom's happy hours: weekday afternoons at 2×, Saturday morning at 1.5×. No start notice (slots). */
export const DEMO_HAPPY_HOURS: HappyHours = {
  paused: false,
  notify: false,
  windows: [
    ...([1, 2, 3, 4, 5] as const).map((day) => ({
      day,
      start: "15:00",
      end: "17:00",
      percent: 200 as const,
    })),
    { day: 6, start: "09:00", end: "11:00", percent: 150 },
  ],
};

/**
 * The consent record a join writes (COMPLIANCE §3; `recordConsentChange`), for a seeded answer: the database fills
 * user, shop and time from the membership, and the membership's deferred trigger checks it at commit.
 */
export async function recordSeedConsent(
  tx: SeedTx,
  m: { membershipId: string; userId: string; shopId: string; shopName: string; optedIn: boolean },
): Promise<void> {
  await tx.insert(marketingConsents).values({
    membershipId: m.membershipId,
    userId: m.userId,
    shopId: m.shopId,
    optedIn: m.optedIn,
    source: "join",
    wordingVersion: MARKETING_CONSENT_VERSION,
    wordingHash: sha256(marketingConsentText(m.shopName)),
    actorId: m.userId,
  });
}

type Consent = "in" | "out" | "not_asked";
type DemoFeedback = {
  stars: 1 | 2 | 3 | 4 | 5;
  daysAgo: number;
  chips: readonly string[];
  note: string | null;
  idempotencyKey: string;
  reply?: string;
};

type DemoMember = {
  key: string;
  id: string;
  name: string;
  memberId: MemberId;
  phone: string;
  adult: boolean;
  consent: Consent;
  muted: boolean;
  joinedDaysAgo: number;
  lastVisitDaysAgo: number;
  visits: number;
  gold: number;
  feedback: DemoFeedback | null;
};

/**
 * Six Brew & Bloom regulars (seed-only, like DEMO_FRIENDS): one feedback at each star rating, every consent state,
 * one muted, one under 18, and Gareth for the win-back (last visit 75 days ago, no feedback).
 */
export const DEMO_MEMBERS: readonly DemoMember[] = [
  {
    key: "member-leah",
    id: "0199d3e0-0000-7000-8000-000000000031",
    name: "Leah Morgan",
    memberId: memberIdOf("DEMT25"),
    phone: "+447700900126",
    adult: true,
    consent: "in",
    muted: false,
    joinedDaysAgo: 210,
    lastVisitDaysAgo: 3,
    visits: 14,
    gold: 420,
    feedback: {
      stars: 5,
      daysAgo: 3,
      chips: ["great-coffee", "friendly-staff"],
      note: "Best flat white in Camden, and the team always remembers my order.",
      idempotencyKey: "0199d3e0-0000-7000-8000-000000000061",
    },
  },
  {
    key: "member-owen",
    id: "0199d3e0-0000-7000-8000-000000000032",
    name: "Owen Price",
    memberId: memberIdOf("DEMV26"),
    phone: "+447700900127",
    adult: true,
    consent: "in",
    muted: true,
    joinedDaysAgo: 150,
    lastVisitDaysAgo: 6,
    visits: 9,
    gold: 270,
    feedback: {
      stars: 4,
      daysAgo: 6,
      chips: ["cosy-space", "quick-service"],
      note: null,
      idempotencyKey: "0199d3e0-0000-7000-8000-000000000062",
    },
  },
  {
    key: "member-hannah",
    id: "0199d3e0-0000-7000-8000-000000000033",
    name: "Hannah Webb",
    memberId: memberIdOf("DEMW27"),
    phone: "+447700900128",
    adult: true,
    consent: "out",
    muted: false,
    joinedDaysAgo: 95,
    lastVisitDaysAgo: 9,
    visits: 5,
    gold: 150,
    feedback: {
      stars: 3,
      daysAgo: 9,
      chips: ["long-wait"],
      note: "Good coffee, but the lunchtime queue is long.",
      idempotencyKey: "0199d3e0-0000-7000-8000-000000000063",
    },
  },
  {
    key: "member-daniel",
    id: "0199d3e0-0000-7000-8000-000000000034",
    name: "Daniel Hughes",
    memberId: memberIdOf("DEMX28"),
    phone: "+447700900129",
    adult: false,
    consent: "not_asked",
    muted: false,
    joinedDaysAgo: 40,
    lastVisitDaysAgo: 12,
    visits: 2,
    gold: 60,
    feedback: {
      stars: 2,
      daysAgo: 12,
      chips: ["order-wrong"],
      note: "My order was wrong and it took a while to sort out.",
      idempotencyKey: "0199d3e0-0000-7000-8000-000000000064",
      reply:
        "Sorry your order was wrong, Daniel. Thank you for telling us: we've changed how we label lunchtime orders.",
    },
  },
  {
    key: "member-zara",
    id: "0199d3e0-0000-7000-8000-000000000035",
    name: "Zara Ali",
    memberId: memberIdOf("DEMY29"),
    phone: "+447700900130",
    adult: true,
    consent: "in",
    muted: false,
    joinedDaysAgo: 75,
    lastVisitDaysAgo: 2,
    visits: 6,
    gold: 180,
    feedback: {
      stars: 1,
      daysAgo: 2,
      chips: ["long-wait", "too-noisy"],
      note: "Waited twenty minutes for a takeaway coffee.",
      idempotencyKey: "0199d3e0-0000-7000-8000-000000000065",
    },
  },
  {
    key: "member-gareth",
    id: "0199d3e0-0000-7000-8000-000000000036",
    name: "Gareth Lewis",
    memberId: memberIdOf("DEMZ32"),
    phone: "+447700900131",
    adult: true,
    consent: "in",
    muted: false,
    joinedDaysAgo: 300,
    lastVisitDaysAgo: 75,
    visits: 11,
    gold: 330,
    feedback: null,
  },
];

const DEMO_ANNOUNCEMENT = {
  id: "0199d3e0-0000-7000-8000-000000000071",
  title: "Our winter menu is here",
  body: "Spiced oat lattes, cinnamon buns and a new brunch plate. Come and try them this week.",
};

/** Everything above, in the demo seed's transaction. */
export async function seedEngagement(
  tx: SeedTx,
  ctx: EngagementContext,
): Promise<EngagementResult> {
  const result: EngagementResult = {
    members: 0,
    feedback: 0,
    suggestions: 0,
    announcements: 0,
  };
  const winback = await seedMembers(tx, ctx, result);
  const brew = ctx.shops.brew;
  const drafts = [
    ...(ctx.newCustomerBrewMembership
      ? [birthdayDraft(ctx.now, ctx.newCustomerBrewMembership)]
      : []),
    ...(winback ? [winbackDraft(winback)] : []),
  ];
  if (drafts.length > 0) {
    const rows = await tx
      .insert(suggestions)
      .values(drafts.map((d) => ({ ...d, shopId: brew.id, status: "open" as const })))
      .onConflictDoNothing()
      .returning({ id: suggestions.id });
    result.suggestions = rows.length;
  }
  result.announcements = await seedAnnouncement(tx, ctx);
  return result;
}

function birthdayDraft(now: Date, membershipId: string) {
  const { cycle } = customerBirthday(now);
  const d = DEFAULT_TEMPLATES.birthday;
  return {
    membershipId,
    kind: "birthday" as const,
    cycle,
    expiresAt: birthdayExpiresAt(cycle),
    title: d.title,
    description: d.description,
    terms: d.terms,
    validDays: d.validDays,
  };
}

function winbackDraft(m: { membershipId: string; lastVisitAt: Date; joinedAt: Date }) {
  const d = DEFAULT_TEMPLATES.winback;
  return {
    membershipId: m.membershipId,
    kind: "winback" as const,
    cycle: winbackCycle(m.lastVisitAt, m.joinedAt),
    title: d.title,
    description: d.description,
    terms: d.terms,
    validDays: d.validDays,
  };
}

/**
 * The regulars: user, complete profile, Brew & Bloom membership (consent answer recorded, an opening balance on the
 * ledger like the customer's, P1-17), and their feedback. Returns the win-back member's new membership, if made.
 */
async function seedMembers(
  tx: SeedTx,
  ctx: EngagementContext,
  result: EngagementResult,
): Promise<{ membershipId: string; lastVisitAt: Date; joinedAt: Date } | null> {
  const brew = ctx.shops.brew;
  let winback: { membershipId: string; lastVisitAt: Date; joinedAt: Date } | null = null;
  // The chips in force (P4-09), retired ones included, so each label reads as it did when it was chosen.
  const [chipRow] = await tx
    .select({ value: contentSettings.value })
    .from(contentSettings)
    .where(eq(contentSettings.key, "review_chips"));
  const chipList = contentSettingValue("review_chips", chipRow?.value);
  for (const m of DEMO_MEMBERS) {
    const [created] = await tx
      .insert(users)
      .values({
        id: m.id,
        name: m.name,
        email: ctx.demoEmail(ctx.emailBase, m.key),
        emailVerified: true,
      })
      .onConflictDoNothing({ target: users.id })
      .returning({ id: users.id });
    if (!created) continue;
    result.members += 1;
    const sealed = sealField(fieldKeyring(), m.phone, profilePhoneContext(m.id));
    const joinedAt = daysAgo(ctx.now, m.joinedDaysAgo);
    await tx.insert(customerProfiles).values({
      userId: m.id,
      fullName: m.name,
      memberId: m.memberId,
      phoneEnc: sealed.ciphertext,
      phoneKeyId: sealed.keyId,
      phoneHash: phoneBlindIndex(m.phone),
      isAdultConfirmed: m.adult,
      adultConfirmedAt: m.adult ? joinedAt : null,
      ageDeclaredAt: joinedAt,
    });
    const lastVisitAt = daysAgo(ctx.now, m.lastVisitDaysAgo);
    const optIn = m.consent === "not_asked" ? null : m.consent === "in";
    const [membership] = await tx
      .insert(memberships)
      .values({
        userId: m.id,
        shopId: brew.id,
        joinedAt,
        lastVisitAt,
        purchaseCount: m.visits,
        progressGold: m.gold,
        muted: m.muted,
        marketingOptIn: optIn,
      })
      .returning({ id: memberships.id });
    if (!membership) throw new Error(`demo seed: no membership for ${m.key}`);
    if (optIn !== null)
      await recordSeedConsent(tx, {
        membershipId: membership.id,
        userId: m.id,
        shopId: brew.id,
        shopName: brew.name,
        optedIn: optIn,
      });
    await tx.insert(ledgerEntries).values({
      membershipId: membership.id,
      shopId: brew.id,
      type: "adjustment",
      points: m.gold,
      idempotencyKey: `opening:${membership.id}`,
      ref: { reason: "opening", ingots: 0 },
    });
    if (m.feedback) {
      const f: DemoFeedback = m.feedback;
      const at = daysAgo(ctx.now, f.daysAgo);
      const [row] = await tx
        .insert(feedback)
        .values({
          shopId: brew.id,
          membershipId: membership.id,
          stars: f.stars,
          chips: chipsById(chipList, f.chips),
          note: f.note,
          idempotencyKey: f.idempotencyKey,
          createdAt: at,
        })
        .returning({ id: feedback.id });
      if (!row) throw new Error(`demo seed: no feedback for ${m.key}`);
      result.feedback += 1;
      if (f.reply)
        await tx.insert(feedbackReplies).values({
          feedbackId: row.id,
          shopId: brew.id,
          body: f.reply,
          repliedBy: ctx.ownerId,
          createdAt: new Date(at.getTime() + 3 * HOUR_MS),
        });
    } else if (m.lastVisitDaysAgo >= 60 && optIn === true && !m.muted) {
      winback = { membershipId: membership.id, lastVisitAt, joinedAt };
    }
  }
  return winback;
}

/**
 * One announcement Brew & Bloom sent about ten days ago: scheduled with its notice slot (the cap's record), then sent
 * to the opted-in, unmuted members who had joined by then, in-app only (no email, PRODUCT §9). Inbox rows live in
 * monthly partitions made from the migration's month on (a fresh database has no earlier one), so within the first 10
 * days of a month it is dated the 1st (UTC) instead; it then holds one of the shop's two weekly slots until the 8th.
 */
async function seedAnnouncement(tx: SeedTx, ctx: EngagementContext): Promise<number> {
  const brew = ctx.shops.brew;
  const monthStart = new Date(Date.UTC(ctx.now.getUTCFullYear(), ctx.now.getUTCMonth(), 1));
  const sendAt = new Date(Math.max(daysAgo(ctx.now, 10).getTime(), monthStart.getTime()));
  const [created] = await tx
    .insert(announcements)
    .values({
      id: DEMO_ANNOUNCEMENT.id,
      shopId: brew.id,
      createdBy: ctx.ownerId,
      title: DEMO_ANNOUNCEMENT.title,
      body: DEMO_ANNOUNCEMENT.body,
      sendAt,
      createdAt: new Date(sendAt.getTime() - DAY_MS),
    })
    .onConflictDoNothing({ target: announcements.id })
    .returning({ id: announcements.id });
  if (!created) return 0;
  await tx
    .insert(shopNotices)
    .values({ shopId: brew.id, kind: "announcement", refId: created.id, countsAt: sendAt });
  const demoPeople = [ctx.customerId, ...DEMO_MEMBERS.map((m) => m.id)];
  const recipients = await tx
    .select({ userId: memberships.userId, joinedAt: memberships.joinedAt })
    .from(memberships)
    .where(
      and(
        eq(memberships.shopId, brew.id),
        inArray(memberships.userId, demoPeople),
        eq(memberships.marketingOptIn, true),
        eq(memberships.muted, false),
        isNull(memberships.leftAt),
      ),
    );
  const reached = recipients.filter((r) => r.joinedAt <= sendAt).map((r) => r.userId);
  if (reached.length > 0)
    await tx.insert(notifications).values(
      reached.map((userId) => ({
        id: newId(),
        userId,
        shopId: brew.id,
        type: "announcement",
        category: "marketing" as const,
        payload: {
          shopId: brew.id,
          announcementId: created.id,
          title: DEMO_ANNOUNCEMENT.title,
          body: DEMO_ANNOUNCEMENT.body,
        },
        readAt: new Date(Math.min(sendAt.getTime() + 2 * HOUR_MS, ctx.now.getTime())),
        createdAt: sendAt,
      })),
    );
  await tx
    .update(announcements)
    .set({ status: "sent", sentAt: sendAt, recipientCount: reached.length })
    .where(eq(announcements.id, created.id));
  return 1;
}

/**
 * P3-14 step B2 (human chose option a, 7 Dec; security design check APPROVE WITH CHANGES, docs/plans/p3-14-steps.md):
 * Brew & Bloom's offers of every kind, published through the offer service as its demo owner (`ownerScopeForDemoSeed`,
 * RLS and every service rule), never inserted as moz_worker, which may not write `offers` (0103, C-301). Brew & Bloom
 * only: no other demo shop has an owner to write as. Every offer goes out with `notify: false` (no new-offer push or
 * inbox); the private offer goes to the demo customer's own membership, so its send job gives the customer one in-app
 * notice (consent and quiet hours still apply). Each offer is its own transaction after the main seed transaction.
 * Idempotent by (shop, kind, title): a re-run publishes nothing, so it uses none of the shop's daily publish budget
 * (`OFFER_PUBLISHES_PER_DAY`, a Redis window that outlives `--reset`); the seed publishes six, leaving 14 for Demo 4.
 * When the budget is already used (several resets in one day), the published offers are skipped with a warning and the
 * next run fills them in. One system audit row per run (counts only), besides the owner's own row per offer.
 */
export const DEMO_SEED_IP = "127.0.0.1";

/**
 * The demo banners: Brew & Bloom's offer photos, plus two bakery photos for its extra public offers (fix-qa-1212),
 * processed like an uploaded banner (16:9, AVIF + WebP).
 */
const DEMO_BANNERS = [
  { id: "0199d3e0-0000-7000-8000-000000000051", file: "brew-offer1.jpg" },
  { id: "0199d3e0-0000-7000-8000-000000000052", file: "brew-offer2.jpg" },
  { id: "0199d3e0-0000-7000-8000-000000000053", file: "bake-offer1.jpg" },
  { id: "0199d3e0-0000-7000-8000-000000000054", file: "bake-offer2.jpg" },
] as const;

type DemoOffer = {
  kind: "shop" | "daily_drop";
  title: string;
  description: string;
  terms: string | null;
  banner: 0 | 1 | 2 | 3 | null;
  audience: "all" | "members" | "segment" | "private";
  segment?: "lapsed";
  ageRestricted?: boolean;
  stockLimit?: number;
  endsInDays: number;
};

/**
 * One of each kind and audience Demo 4 shows, plus two more public offers so a visitor's feed isn't one card
 * (fix-qa-1212); the Drop is yesterday's (Demo 4's owner publishes today's).
 */
const DEMO_OFFERS: readonly DemoOffer[] = [
  {
    kind: "shop",
    title: "2-for-1 flat whites",
    description: "Bring a friend: two flat whites for the price of one, weekdays until 5pm.",
    terms: "Weekdays until 17:00. One per visit.",
    banner: 0,
    audience: "all",
    endsInDays: 7,
  },
  {
    kind: "shop",
    title: "Free croissant with any large coffee",
    description: "Order any large coffee before 11am and the croissant is on us.",
    terms: "Before 11:00. One per visit.",
    banner: 2,
    audience: "all",
    endsInDays: 10,
  },
  {
    kind: "shop",
    title: "£1 off a loaf of sourdough",
    description: "Baked here every morning: take £1 off any sourdough loaf.",
    terms: "While stocks last. One per visit.",
    banner: 3,
    audience: "all",
    endsInDays: 21,
  },
  {
    kind: "shop",
    title: "Mulled wine with weekend brunch",
    description: "Members get a glass of mulled wine with any brunch plate at the weekend.",
    terms: "18+ only. ID may be asked for.",
    banner: 1,
    audience: "members",
    ageRestricted: true,
    endsInDays: 12,
  },
  {
    kind: "shop",
    title: "We've missed you: a free pastry",
    description: "It's been a while. Have a pastry on us with your next coffee.",
    terms: null,
    banner: 1,
    audience: "segment",
    segment: "lapsed",
    endsInDays: 14,
  },
  {
    kind: "daily_drop",
    title: "Half-price cinnamon buns",
    description: "Today only: every cinnamon bun half price, while they last.",
    terms: null,
    banner: 0,
    audience: "all",
    stockLimit: 20,
    endsInDays: 0,
  },
  {
    kind: "shop",
    title: "A thank-you flat white",
    description: "Thanks for being a regular. Your next flat white is on us.",
    terms: "One per person.",
    banner: null,
    audience: "private",
    endsInDays: 13,
  },
];

export const DEMO_OFFER_TITLES: readonly string[] = DEMO_OFFERS.map((o) => o.title);

export type DemoOffersResult = { offers: number; offersSkipped: number };

/** A ready, attached banner upload whose files sit where the image job puts them; files go up only with a new row. */
async function seedBanner(
  database: Database,
  owner: ShopScope,
  banner: (typeof DEMO_BANNERS)[number],
): Promise<void> {
  const [existing] = await database
    .select({ id: uploads.id })
    .from(uploads)
    .where(eq(uploads.id, banner.id));
  if (existing) return;
  // `public/` is beside the CLIs in the image (/app/public) and at the repo root locally.
  const source = await readFile(path.join(process.cwd(), "public", "demo", "shops", banner.file));
  const { variants: processed } = await processImage(source, "image/jpeg", "offer_banner");
  const row = { id: banner.id, shopId: owner.shopId, purpose: "offer_banner" as const };
  const prefix = variantPrefixOf(row);
  const variants: UploadVariant[] = [];
  for (const v of processed) {
    const key = `${prefix}${v.hash}-${String(v.width)}.${v.format}`;
    await storage.put(key, v.body, `image/${v.format}`);
    variants.push({ format: v.format, width: v.width, height: v.height, key });
  }
  const at = new Date();
  await database.insert(uploads).values({
    ...row,
    requestedBy: owner.userId,
    contentType: "image/jpeg",
    size: source.length,
    status: "ready",
    expiresAt: at,
    etag: `"demo-${sha256(source).slice(0, 16)}"`,
    submittedAt: at,
    processedAt: at,
    attachedAt: at,
    variants,
  });
}

/** The previous UK day's midday (12:00 UTC is 12:00 or 13:00 in London): a Drop published then ended at today's midnight. */
const yesterdayMidday = (now: Date): Date => new Date(`${addDays(londonDate(now), -1)}T12:00:00Z`);

const daysAfter = (at: Date, days: number): Date => new Date(at.getTime() + days * DAY_MS);

/** Brew & Bloom's offers (see the block above). Runs after the main seed transaction has committed. */
export async function seedDemoOffers(
  database: Database,
  ctx: { now: Date; brewShopId: string; customerId: string },
): Promise<DemoOffersResult> {
  const owner = ownerScopeForDemoSeed();
  if (owner.shopId !== ctx.brewShopId)
    throw new Error("demo seed: the demo owner's shop isn't Brew & Bloom");
  const result: DemoOffersResult = { offers: 0, offersSkipped: 0 };
  const have = await withScope(owner, (q) =>
    q
      .select({ kind: offers.kind, title: offers.title })
      .from(offers)
      .where(eq(offers.shopId, owner.shopId)),
  );
  const missing = DEMO_OFFERS.filter(
    (o) => !have.some((h) => h.kind === o.kind && h.title === o.title),
  );
  // No object storage (staging before H-08b, KI-235): a published offer needs its banner (offers_published_complete),
  // so the offers with one are left for the first run with storage (idempotent by title, so it adds them) instead of
  // failing the release; the private offer has no banner and goes in.
  const withBanners = storageConfigured("public");
  const toSeed = withBanners ? missing : missing.filter((o) => o.banner === null);
  const noStorage = missing.length - toSeed.length;
  if (noStorage > 0)
    console.warn(
      `[db] object storage is not configured: ${String(noStorage)} Brew & Bloom offer(s) with a banner not seeded (the next run with storage adds them)`,
    );
  else if (toSeed.some((o) => o.banner !== null))
    for (const banner of DEMO_BANNERS) await seedBanner(database, owner, banner);
  result.offersSkipped = noStorage;
  let budgetSkipped = 0;
  let budgetUsed = false;
  // The system row is written even when a step fails part-way, with the counts reached (security review B2 L1).
  let completed = false;
  try {
    for (const o of toSeed) {
      const audience = o.audience;
      if (audience === "private") {
        await seedPrivateOffer(database, owner, o, ctx);
        result.offers += 1;
        continue;
      }
      if (budgetUsed) {
        budgetSkipped += 1;
        result.offersSkipped += 1;
        continue;
      }
      const at = o.kind === "daily_drop" ? yesterdayMidday(ctx.now) : ctx.now;
      const banner = o.banner === null ? null : DEMO_BANNERS[o.banner].id;
      try {
        await transaction(owner, (tx) =>
          createOffer(
            owner,
            {
              kind: o.kind,
              title: o.title,
              description: o.description,
              terms: o.terms,
              bannerUploadId: banner,
              startsAt: "now",
              endsAt: o.kind === "daily_drop" ? null : daysAfter(at, o.endsInDays),
              audience,
              audienceSegment: o.segment ?? null,
              ageRestricted: o.ageRestricted ?? false,
              claimsPerCustomer: 1,
              stockLimit: o.stockLimit ?? null,
              notify: false,
              publish: true,
              ip: DEMO_SEED_IP,
            },
            tx,
            at,
          ),
        );
        result.offers += 1;
      } catch (err) {
        // The owner already took that day's Drop (one per UK day; security review B2 L5): skip it, like a full budget.
        const dropTaken =
          o.kind === "daily_drop" && err instanceof AppError && err.code === "CONFLICT";
        if (!dropTaken && !(err instanceof AppError && err.code === "RATE_LIMITED")) throw err;
        if (!dropTaken) budgetUsed = true;
        budgetSkipped += 1;
        result.offersSkipped += 1;
      }
    }
    if (budgetSkipped > 0)
      console.warn(
        `[db] ${String(budgetSkipped)} Brew & Bloom offer(s) not seeded: today's publish budget is used, or the owner already posted that day's Drop (the next run adds what it can)`,
      );
    completed = true;
  } finally {
    await recordAudit(database, {
      actorId: null,
      actorRole: "system",
      action: "demo.seed_as_owner",
      entity: "shop",
      entityId: owner.shopId,
      meta: {
        offers: result.offers,
        skipped: result.offersSkipped,
        ...(completed ? {} : { failed: true }),
      },
      ip: DEMO_SEED_IP,
    });
  }
  return result;
}

/** The private offer goes to the demo customer's own Brew & Bloom membership, through the private-offer service. */
async function seedPrivateOffer(
  database: Database,
  owner: ShopScope,
  o: DemoOffer,
  ctx: { now: Date; customerId: string },
): Promise<void> {
  const [own] = await database
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, ctx.customerId),
        eq(memberships.shopId, owner.shopId),
        isNull(memberships.leftAt),
      ),
    );
  if (!own) throw new Error("demo seed: the demo customer has no Brew & Bloom membership");
  await transaction(owner, (tx) =>
    sendPrivateOffer(
      owner,
      {
        title: o.title,
        description: o.description,
        terms: o.terms,
        endsAt: daysAfter(ctx.now, o.endsInDays),
        ageRestricted: o.ageRestricted ?? false,
        target: { membershipId: own.id },
        ip: DEMO_SEED_IP,
      },
      tx,
      ctx.now,
    ),
  );
}
