import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { MemberId } from "@/lib/brand";
import { normaliseMemberId } from "@/lib/codes";
import { chipsById } from "@/lib/feedback";
import { newId } from "@/lib/id";
import type { HappyHours } from "@/lib/loyalty/happy-hour";
import { MARKETING_CONSENT_VERSION, marketingConsentText } from "@/lib/marketing-consent";
import { DEFAULT_TEMPLATES, birthdayExpiresAt, winbackCycle } from "@/lib/suggestions";
import { addDays, londonDate } from "@/lib/time";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import {
  announcements,
  customerProfiles,
  feedback,
  feedbackReplies,
  ledgerEntries,
  marketingConsents,
  memberships,
  notifications,
  shopNotices,
  suggestions,
  users,
} from "./schema";
import type { Database } from "./client";

/**
 * P3-14: the engagement data P3's Demo 4 script and the phase gate show (docs/phases/P3.md P3-14, DEMO_GUIDE "Demo 4
 * data"): Brew & Bloom regulars who opted in, opted out, never answered or muted the shop, their feedback at every star
 * rating (one with the shop's reply), an open birthday treat and win-back in the suggestions inbox, happy hours, and
 * one sent announcement. Offers wait for a decision: moz_worker may not write `offers` (0103, C-301) and only Brew &
 * Bloom has an owner to write them as (FOLLOWUPS [P3-14] L148).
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
          chips: chipsById(f.chips),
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
