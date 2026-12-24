import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as LegalModule from "@/content/legal";
import { LEGAL_PAGES } from "@/content/legal";
import { playerDayId } from "@/lib/fraud/entity";
import { boardName } from "@/lib/game/board";
import { validatePlay } from "@/lib/game/plausibility";
import { GAME_PLATFORM_DEFAULTS } from "@/lib/game/rewards";
import { londonWeekStart } from "@/lib/time";
import { mintCustomerScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { observeQueries, testOwnerDb as db } from "@/server/db/client";
import type { customerProfiles } from "@/server/db/schema";
import {
  auditLogs,
  featureFlags,
  fraudFlags,
  gamePlatformSettings,
  gameRewardSettings,
  gameSessions,
  integrityIssues,
  ledgerEntries,
  memberships,
  outbox,
  shops,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { flagGameScoreJob, GAME_FLAG_RULE } from "@/server/jobs/game-flag";
import { payGameRewardJob } from "@/server/jobs/game-reward";
import type { GameFlagReason } from "@/server/jobs/registry";
import { transaction } from "@/server/repos/_base";
import {
  loadGameBoard,
  loadGameStart,
  readGameRewardSettings,
  saveGameRewardSettings,
  type ScoreClaim,
  setBoardOptIn,
  startGameSession,
  submitGameScore,
} from "@/server/services/game";
import { runIntegrityCheck } from "@/server/services/integrity-job";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { type Aim, recordGame } from "../support/game-plays";
import { clearOfUkMidnight, todayAgo } from "../support/uk-clock";

// The registry the app reads, made editable for this file (as game-settings-legal.test.ts): a test signs the Game Rules
// off or makes them a draft again.
vi.mock("@/content/legal", async (importOriginal) => {
  const real = await importOriginal<typeof LegalModule>();
  return { ...real, LEGAL_PAGES: { ...real.LEGAL_PAGES } };
});

/**
 * P4-07 step D: the Stack the Gold services and jobs over the database walls of step C (plan docs/plans/p4-07.md
 * §3–§6; design check 10 Dec). Sessions that need a past start are written as the table owner (the guard still sets
 * the UK day and week); everything the player does goes through the services under their own scope.
 */

type Shop = Awaited<ReturnType<typeof makeShop>>;
type Player = { id: string; scope: ReturnType<typeof mintCustomerScope>; membershipId: string };

const MIN = 60_000;
/**
 * Six bars then over: score 6 (≥ the platform's lowest threshold, 5), each drop ≥ 400 ms (a human pace). Perfect
 * drops keep the bar's width, so every seed has them (cuts can leave a bar too narrow to cut again).
 */
const SIX: Aim[] = ["perfect", "cut", "perfect", "perfect", "perfect", "perfect", "over"];
const TWO: Aim[] = ["perfect", "perfect", "over"];

async function player(shop: Shop, profile: Partial<typeof customerProfiles.$inferInsert> = {}) {
  const u = await makeUser();
  await makeCustomerProfile(u.id, profile);
  const m = await makeMembership(u.id, shop.id);
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }), membershipId: m.id };
}

async function rewardShop(threshold = 5, bonusGold = 10) {
  const shop = await makeShop();
  await makeProgramme(shop.id, 1_000);
  await db()
    .insert(gameRewardSettings)
    .values({ shopId: shop.id, enabled: true, threshold, bonusGold });
  return shop;
}

const setFlag = (key: "game_rewards" | "game_paused", enabled: boolean) =>
  db()
    .insert(featureFlags)
    .values({ key, enabled, description: "test" })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled } });

const start = (p: Pick<Player, "scope">, shopId: string | null, staffShopIds: string[] = []) =>
  transaction(p.scope, (tx) => startGameSession(p.scope, { shopId, staffShopIds }, tx));

const submit = (p: Pick<Player, "scope">, claim: ScoreClaim) =>
  transaction(p.scope, (tx) => submitGameScore(p.scope, claim, tx));

/** An open session started `agoMs` ago, written as the owner (a fresh start can't have played for seconds yet). */
async function openSession(
  p: Player,
  shop: Shop | null,
  // "today": 10 minutes back for the score's wall-clock bound, but never before UK midnight (KI-349).
  agoMs: number | "today" = "today",
  reward: { threshold: number; bonusGold: number; slot?: number } | null = null,
) {
  const [row] = await db()
    .insert(gameSessions)
    .values({
      userId: p.id,
      shopId: shop?.id ?? null,
      membershipId: shop ? p.membershipId : null,
      startedAt: new Date(Date.now() - (agoMs === "today" ? todayAgo(10 * MIN) : agoMs)),
      ukDay: "2000-01-01",
      weekStart: "2000-01-01",
      eligible: !!reward,
      eligibleSlot: reward ? (reward.slot ?? 1) : null,
      threshold: reward?.threshold ?? null,
      bonusGold: reward?.bonusGold ?? null,
    })
    .returning();
  if (!row) throw new Error("no session");
  return row;
}

const claimFor = (
  session: { id: string; seed: number },
  aims: Aim[] = SIX,
  minMs = 400,
): ScoreClaim => {
  const g = recordGame(session.seed, aims, { minMs });
  return { sessionId: session.id, seed: session.seed, score: g.score, drops: g.drops };
};

const sessionRow = async (id: string) => {
  const [row] = await db().select().from(gameSessions).where(eq(gameSessions.id, id));
  return row;
};

const bonusRows = (membershipId: string) =>
  db()
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.membershipId, membershipId), eq(ledgerEntries.type, "bonus_game")));

type Queued = { id: string; queue: string; jobName: string; data: Record<string, unknown> };
const queued = async (queue: string, jobName: string): Promise<Queued[]> => {
  const rows = await db()
    .select()
    .from(outbox)
    .where(and(eq(outbox.queue, queue), eq(outbox.jobName, jobName)));
  return rows.map((r) => ({
    id: r.id,
    queue: r.queue,
    jobName: r.jobName,
    data: (r.payload as { data: Record<string, unknown> }).data,
  }));
};
const flagJobsOf = async (sessionId: string | null, reason?: GameFlagReason) =>
  (await queued("fraud", "game-flag")).filter(
    (j) => j.data.sessionId === sessionId && (!reason || j.data.reason === reason),
  );
const payJobsOf = async (sessionId: string) =>
  (await queued("game", "reward-pay")).filter((j) => j.data.sessionId === sessionId);

const runFlagJobs = async (p: Pick<Player, "scope">, jobs: Queued[]) => {
  for (const j of jobs)
    await flagGameScoreJob(j.data as Parameters<typeof flagGameScoreJob>[0], p.scope);
};

const flagsOf = (userId: string) =>
  db()
    .select()
    .from(fraudFlags)
    .where(
      and(eq(fraudFlags.rule, GAME_FLAG_RULE), sql`${fraudFlags.details}->>'userId' = ${userId}`),
    );

// The file's sessions and the code's "today" must share one UK day (KI-349).
beforeAll(() => clearOfUkMidnight(), 3 * MIN);

beforeEach(async () => {
  await setFlag("game_rewards", true);
  await setFlag("game_paused", false);
  await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
});

afterEach(async () => {
  await db().update(gamePlatformSettings).set({
    eligiblePlaysPerDay: GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay,
    bonusMaxGold: GAME_PLATFORM_DEFAULTS.bonusMaxGold,
    thresholdMin: GAME_PLATFORM_DEFAULTS.thresholdMin,
    thresholdMax: GAME_PLATFORM_DEFAULTS.thresholdMax,
  });
});

describe("[P4-07] starting a game", () => {
  it("[P4-07] practice, a rewarded play with its snapshot, another shop FORBIDDEN, the game paused NOT_FOUND", async () => {
    const shop = await rewardShop(20, 10);
    const other = await makeShop();
    const p = await player(shop);

    const practice = await start(p, null);
    expect(practice).toMatchObject({ eligible: false, reason: "practice", threshold: null });

    const rewarded = await start(p, shop.id);
    expect(rewarded).toMatchObject({
      eligible: true,
      reason: "eligible",
      threshold: 20,
      bonusGold: 10,
      playsLeftToday: GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay - 1,
    });
    // The new start superseded the practice game (one open game per player).
    expect((await sessionRow(practice.sessionId))?.status).toBe("superseded");

    await expect(start(p, other.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setFlag("game_paused", true);
    await expect(start(p, null)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("[P4-07] staff of the shop, the kill switch off and the shop's switch off start board plays (no slot spent)", async () => {
    const shop = await rewardShop();
    const p = await player(shop);
    expect(await start(p, shop.id, [shop.id])).toMatchObject({ eligible: false, reason: "staff" });
    // The database decides even when the service is told nothing: a team row of any kind (here inactive).
    await makeStaff(shop.id, p.id, "staff", { active: false });
    expect(await start(p, shop.id)).toMatchObject({ eligible: false, reason: "off" });

    const q = await player(shop);
    await setFlag("game_rewards", false);
    expect(await start(q, shop.id)).toMatchObject({ eligible: false, reason: "off" });
    await setFlag("game_rewards", true);
    await db()
      .update(gameRewardSettings)
      .set({ enabled: false })
      .where(eq(gameRewardSettings.shopId, shop.id));
    expect(await start(q, shop.id)).toMatchObject({
      eligible: false,
      reason: "off",
      playsLeftToday: GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay,
    });
  });

  it("[P4-07] 10 rewarded plays a day, then practice said before play; the 10th and 11th started in parallel → one eligible", async () => {
    const shop = await rewardShop();
    const p = await player(shop);
    for (let slot = 1; slot <= 9; slot++) {
      const s = await openSession(p, shop, 0, { threshold: 5, bonusGold: 10, slot });
      await db()
        .update(gameSessions)
        .set({ status: "superseded" })
        .where(eq(gameSessions.id, s.id));
    }
    const [a, b] = await Promise.all([start(p, shop.id), start(p, shop.id)]);
    expect([a.eligible, b.eligible].filter(Boolean)).toHaveLength(1);
    const eleventh = [a, b].find((x) => !x.eligible);
    expect(eleventh).toMatchObject({ reason: "used_up", playsLeftToday: 0 });
    expect(await start(p, shop.id)).toMatchObject({ eligible: false, reason: "used_up" });
    const slots = await db()
      .select({ slot: gameSessions.eligibleSlot })
      .from(gameSessions)
      .where(and(eq(gameSessions.userId, p.id), eq(gameSessions.eligible, true)));
    expect(slots.map((r) => r.slot).sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it("[P4-07] C-143 plan states at start: active, expiring, grace, restricted play; suspended and closed PLAN_RESTRICTED", async () => {
    const shop = await rewardShop();
    const p = await player(shop);
    for (const status of ["active", "expiring", "grace", "restricted"] as const) {
      await db().update(shops).set({ status }).where(eq(shops.id, shop.id));
      expect(typeof (await start(p, shop.id)).seed, status).toBe("number");
    }
    for (const status of ["suspended", "closed"] as const) {
      await db()
        .update(shops)
        .set({ status, closedAt: status === "closed" ? new Date() : null })
        .where(eq(shops.id, shop.id));
      await expect(start(p, shop.id), status).rejects.toMatchObject({ code: "PLAN_RESTRICTED" });
    }
  });
});

describe("[P4-07] submitting a score", () => {
  it("[P4-07] an honest practice game is scored, the best kept; an identical retry gets the stored result with no flag", async () => {
    const shop = await makeShop();
    const p = await player(shop);
    const s = await openSession(p, null);
    const claim = claimFor(s);
    const first = await submit(p, claim);
    expect(first).toEqual({
      status: "scored",
      score: 6,
      best: 6,
      weeklyRank: null,
      reward: "practice",
    });
    expect(await submit(p, claim)).toEqual(first);
    const row = await sessionRow(s.id);
    expect(row).toMatchObject({ status: "scored", score: 6, rejectReason: null });
    expect(row?.drops).toEqual(claim.drops);
    expect(await flagJobsOf(s.id)).toEqual([]);
  });

  it("[P4-07] forged, replayed, too fast and expired scores are refused with one generic answer, flagged, no ledger row", async () => {
    const shop = await rewardShop();
    const p = await player(shop);
    const stranger = await player(shop);

    // A used session sent a different body → refused, the stored game unchanged.
    const used = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10 });
    const honest = claimFor(used);
    expect(await submit(p, honest)).toMatchObject({ status: "scored" });
    expect(await submit(p, { ...honest, score: honest.score + 1 })).toEqual({
      status: "unverified",
    });
    expect((await sessionRow(used.id))?.score).toBe(6);
    expect(await flagJobsOf(used.id, "resubmitted")).toHaveLength(1);

    // A session id the server didn't issue, and another player's session (RLS: the same as unknown).
    expect(await submit(p, { ...honest, sessionId: crypto.randomUUID() })).toEqual({
      status: "unverified",
    });
    const theirs = await openSession(stranger, null);
    expect(await submit(p, claimFor(theirs))).toEqual({ status: "unverified" });
    expect((await sessionRow(theirs.id))?.status).toBe("open");
    expect(await flagJobsOf(null, "unknown_session")).toHaveLength(2);

    // A seed the session didn't issue.
    const s2 = await openSession(p, null);
    expect(await submit(p, { ...claimFor(s2), seed: s2.seed ^ 1 })).toEqual({
      status: "unverified",
    });
    expect(await sessionRow(s2.id)).toMatchObject({
      status: "rejected",
      rejectReason: "seed_mismatch",
    });

    // Too fast for the score: the validator's own reason is stored (never sent).
    const s3 = await openSession(p, null);
    // Six bars claimed in 770 ms of game time (the human floor is 150 ms a bar).
    const fast = { ...claimFor(s3), drops: [110, 110, 110, 110, 110, 110, 110] };
    const verdict = validatePlay(fast, { startedAt: s3.startedAt.getTime(), now: Date.now() });
    expect(verdict.ok).toBe(false);
    expect(await submit(p, fast)).toEqual({ status: "unverified" });
    expect((await sessionRow(s3.id))?.rejectReason).toBe(verdict.ok ? null : verdict.reason);
    // The same refused body again is the stored answer, with no second flag.
    expect(await submit(p, fast)).toEqual({ status: "unverified" });
    expect(await flagJobsOf(s3.id)).toHaveLength(1);

    // Past the session's maximum age (30 minutes).
    const s4 = await openSession(p, null, 31 * MIN);
    expect(await submit(p, claimFor(s4))).toEqual({ status: "unverified" });
    expect(await sessionRow(s4.id)).toMatchObject({ status: "rejected", rejectReason: "expired" });

    // A newer start replaced this game.
    const s5 = await openSession(p, null);
    await start(p, null);
    expect(await submit(p, claimFor(s5))).toEqual({ status: "superseded" });

    // No ledger row for any of it beyond the one honest rewarded game (still pending: the worker pays).
    expect(await bonusRows(p.membershipId)).toEqual([]);

    // The flags: one per player and UK day (rule + entity), the first refusal's session kept for retention. A
    // session refused for its age is flagged on the UK day it started: in the half hour after UK midnight the
    // 31-minute-old one started yesterday, a second day and so a second flag (KI-349).
    await runFlagJobs(p, await queued("fraud", "game-flag"));
    const flags = await flagsOf(p.id);
    const byDay = new Map(flags.map((f) => [f.entityId, f]));
    const ukDay = used.ukDay;
    expect(flags).toHaveLength(s4.ukDay === ukDay ? 1 : 2);
    expect(byDay.get(playerDayId(p.id, ukDay))).toMatchObject({
      entity: "game_player_day",
      status: "open",
      details: { userId: p.id, ukDay, reason: "resubmitted", sessionId: used.id },
    });
    if (s4.ukDay !== ukDay)
      expect(byDay.get(playerDayId(p.id, s4.ukDay))).toMatchObject({
        status: "open",
        details: { userId: p.id, ukDay: s4.ukDay, reason: "expired", sessionId: s4.id },
      });
    expect(await flagsOf(stranger.id)).toEqual([]);
  });

  it("[P4-07] a flag job names only the producer's own session (another player's id in the payload is dropped)", async () => {
    const shop = await makeShop();
    const p = await player(shop);
    const q = await player(shop);
    const theirs = await openSession(q, null);
    await flagGameScoreJob(
      {
        sessionId: theirs.id,
        ukDay: "2026-12-10",
        reason: "too_fast",
        score: 5,
        gameMs: 100,
        drops: 6,
      },
      p.scope,
    );
    const [flag] = await flagsOf(p.id);
    expect(flag?.details).not.toHaveProperty("sessionId");
    expect(flag?.entityId).toBe(playerDayId(p.id, "2026-12-10"));
  });
});

describe("[P4-07] rewards", () => {
  it("[P4-07] a rewarded game at its threshold waits, the worker pays once (+progress), a second run and a retry pay nothing", async () => {
    const shop = await rewardShop(5, 10);
    const p = await player(shop);
    const s = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10 });
    const claim = claimFor(s);
    expect(await submit(p, claim)).toMatchObject({ status: "scored", score: 6, reward: "coming" });
    expect((await sessionRow(s.id))?.rewardStatus).toBe("pending");
    const jobs = await payJobsOf(s.id);
    expect(jobs).toHaveLength(1);

    const paid = await payGameRewardJob({ sessionId: s.id }, p.scope);
    expect(paid).toMatchObject({ sessionId: s.id, paid: 10 });
    expect(await payGameRewardJob({ sessionId: s.id }, p.scope)).toEqual({
      skipped: "not-pending",
    });
    expect(await submit(p, claim)).toMatchObject({ status: "scored", reward: "coming" });

    const rows = await bonusRows(p.membershipId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      points: 10,
      idempotencyKey: `bonus_game:${p.membershipId}:${s.ukDay}`,
    });
    expect(await sessionRow(s.id)).toMatchObject({
      rewardStatus: "paid",
      rewardLedgerId: rows[0]?.id,
    });
    const [m] = await db().select().from(memberships).where(eq(memberships.id, p.membershipId));
    expect(m?.progressGold).toBe(10);
    // Only the player's own pending session: another account's scope can't have it paid.
    const q = await player(shop);
    expect(await payGameRewardJob({ sessionId: s.id }, q.scope)).toEqual({
      skipped: "not-pending",
    });

    // P1-17: the nightly reconciliation reads the paid bonus clean.
    await runIntegrityCheck(systemScope("game reward integrity test"));
    const issues = await db()
      .select()
      .from(integrityIssues)
      .where(
        and(
          inArray(integrityIssues.entityId, [p.membershipId, shop.id]),
          isNull(integrityIssues.resolvedAt),
        ),
      );
    expect(issues).toEqual([]);
  });

  it("[P4-07] below the threshold no bonus; one bonus per shop per UK day: the same game sent twice in parallel → one pending, and a later game reads already earned", async () => {
    const shop = await rewardShop(5, 10);
    const p = await player(shop);
    const low = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10, slot: 1 });
    expect(await submit(p, claimFor(low, TWO))).toMatchObject({
      score: 2,
      reward: "below_threshold",
    });

    const s = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10, slot: 2 });
    const claim = claimFor(s);
    const [a, b] = await Promise.all([submit(p, claim), submit(p, claim)]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ reward: "coming" });
    expect(await payJobsOf(s.id)).toHaveLength(1);

    // A third rewarded game the same day (written by the owner: a start would already refuse the reward, LOW 14).
    const third = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10, slot: 3 });
    expect(await submit(p, claimFor(third))).toMatchObject({
      status: "scored",
      reward: "already_today",
    });
    expect((await sessionRow(third.id))?.rewardStatus).toBeNull();
    // And a start now is a board play: today's bonus there is earned (no rewarded play spent).
    expect(await start(p, shop.id)).toMatchObject({ eligible: false, reason: "earned_today" });

    await payGameRewardJob({ sessionId: s.id }, p.scope);
    expect(await bonusRows(p.membershipId)).toHaveLength(1);
  });

  it("[P4-07] C-143 plan states at pay: active, expiring, grace and restricted pay; suspended and closed refuse (no row)", async () => {
    const outcomes: Record<string, unknown> = {};
    for (const status of [
      "active",
      "expiring",
      "grace",
      "restricted",
      "suspended",
      "closed",
    ] as const) {
      const shop = await rewardShop(5, 10);
      const p = await player(shop);
      const s = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10 });
      await submit(p, claimFor(s));
      await db()
        .update(shops)
        .set({ status, closedAt: status === "closed" ? new Date() : null })
        .where(eq(shops.id, shop.id));
      const result = await payGameRewardJob({ sessionId: s.id }, p.scope);
      outcomes[status] = "paid" in result ? "paid" : "refused" in result ? result.refused : result;
      if (!("paid" in result)) expect(await bonusRows(p.membershipId)).toEqual([]);
    }
    expect(outcomes).toEqual({
      active: "paid",
      expiring: "paid",
      grace: "paid",
      restricted: "paid",
      suspended: "shop_suspended",
      closed: "shop_closed",
    });
  });

  it("[P4-07] the worker re-checks at pay: left, kill switch, blocked, erased, team, replay; pays at most today's platform maximum", async () => {
    const refusedFor = async (change: (p: Player, shop: Shop, id: string) => Promise<unknown>) => {
      const shop = await rewardShop(5, 40);
      const p = await player(shop);
      const s = await openSession(p, shop, "today", { threshold: 5, bonusGold: 40 });
      await submit(p, claimFor(s));
      await change(p, shop, s.id);
      const result = await payGameRewardJob({ sessionId: s.id }, p.scope);
      await setFlag("game_rewards", true);
      const row = await sessionRow(s.id);
      return {
        result: "refused" in result ? result.refused : result,
        stored: row?.rewardRefusedReason ?? row?.rewardStatus,
        rows: (await bonusRows(p.membershipId)).length,
      };
    };
    const left = await refusedFor((p) =>
      db()
        .update(memberships)
        .set({ leftAt: new Date() })
        .where(eq(memberships.id, p.membershipId)),
    );
    expect(left).toEqual({ result: "left", stored: "left", rows: 0 });
    expect(await refusedFor(() => setFlag("game_rewards", false))).toMatchObject({
      result: "rewards_off",
      rows: 0,
    });
    expect(
      await refusedFor((p) =>
        db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, p.id)),
      ),
    ).toMatchObject({ result: "blocked", rows: 0 });
    expect(
      await refusedFor((p) =>
        db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, p.id)),
      ),
    ).toMatchObject({ result: "erased", rows: 0 });
    expect(await refusedFor((p, shop) => makeStaff(shop.id, p.id, "staff"))).toMatchObject({
      result: "staff",
      rows: 0,
    });
    // Stored drops that no longer replay to the stored score (written behind the guard, as an owner could).
    expect(
      await refusedFor((_p, _s, id) =>
        db()
          .update(gameSessions)
          .set({ drops: [400, 400] })
          .where(eq(gameSessions.id, id)),
      ),
    ).toMatchObject({ result: "replay_mismatch", rows: 0 });

    // LOW 16: the snapshot was 40; the platform maximum is now 25 → 25 paid.
    const shop = await rewardShop(5, 40);
    const p = await player(shop);
    const s = await openSession(p, shop, "today", { threshold: 5, bonusGold: 40 });
    await submit(p, claimFor(s));
    await db().update(gamePlatformSettings).set({ bonusMaxGold: 25 });
    expect(await payGameRewardJob({ sessionId: s.id }, p.scope)).toMatchObject({ paid: 25 });
  });
});

describe("[P5-14] game rewards while the Game Rules page is a draft again (production, C-308)", () => {
  const pages = LEGAL_PAGES as Record<string, (typeof LEGAL_PAGES)[string]>;
  const rules = pages["game-rules"]!;
  afterEach(() => {
    vi.unstubAllEnvs();
    pages["game-rules"] = rules;
  });

  it("[P5-14] a shop with rewards already on: signed off pays; back to draft, a waiting bonus and a new play pay nothing", async () => {
    const shop = await rewardShop(5, 10);
    const [paid, waiting, late] = await Promise.all([player(shop), player(shop), player(shop)]);
    const won = async (p: Player) => {
      const s = await openSession(p, shop, "today", { threshold: 5, bonusGold: 10 });
      await submit(p, claimFor(s));
      return s.id;
    };
    const [a, b] = [await won(paid), await won(waiting)];

    vi.stubEnv("APP_ENV", "production");
    pages["game-rules"] = { ...rules, draft: false };
    await payGameRewardJob({ sessionId: a }, paid.scope);
    expect(await bonusRows(paid.membershipId)).toHaveLength(1);

    pages["game-rules"] = { ...rules, draft: true };
    expect(await payGameRewardJob({ sessionId: b }, waiting.scope)).toMatchObject({
      refused: "rewards_off",
    });
    expect(await start(late, shop.id)).toMatchObject({ eligible: false, reason: "off" });
    for (const p of [waiting, late]) expect(await bonusRows(p.membershipId)).toEqual([]);
  });
});

describe("[P4-07] the weekly board", () => {
  it("[P4-07] opt-in off by default; 18+ first name + initial, others a handle; rank in the answer; another shop's board FORBIDDEN; a member who left drops off", async () => {
    const shop = await rewardShop();
    const other = await makeShop();
    const sam = await player(shop, { fullName: "Sam Taylor", isAdultConfirmed: true });
    const kid = await player(shop, { fullName: "Alex Young", isAdultConfirmed: false });

    const s1 = await openSession(sam, shop);
    expect(await submit(sam, claimFor(s1))).toMatchObject({ weeklyRank: null });
    expect((await loadGameBoard(sam.scope, shop.id)).rows).toEqual([]);

    expect(await transaction(sam.scope, (tx) => setBoardOptIn(sam.scope, true, tx))).toMatchObject({
      optedIn: true,
    });
    const { handle } = await transaction(kid.scope, (tx) => setBoardOptIn(kid.scope, true, tx));
    const s2 = await openSession(kid, shop);
    expect(await submit(kid, claimFor(s2, TWO))).toMatchObject({ weeklyRank: 2 });

    const board = await loadGameBoard(sam.scope, shop.id);
    expect(board).toMatchObject({ week: londonWeekStart(new Date()), optedIn: true });
    expect(board.rows).toEqual([
      { rank: 1, display: "Sam T.", score: 6, mine: true },
      {
        rank: 2,
        display: boardName({ fullName: null, isAdultConfirmed: false, handle }),
        score: 2,
        mine: false,
      },
    ]);
    // The consent record: one audit row for the switch on (a repeat writes none).
    await transaction(sam.scope, (tx) => setBoardOptIn(sam.scope, true, tx));
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "game_board.opt_in"), eq(auditLogs.entityId, sam.id)));
    expect(audits).toHaveLength(1);

    // A game started before leaving the shop still scores after it (no rank: no board for a former member).
    const s3 = await openSession(sam, shop);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, sam.membershipId));
    expect(await submit(sam, claimFor(s3))).toMatchObject({
      status: "scored",
      score: 6,
      weeklyRank: null,
    });
    await db()
      .update(memberships)
      .set({ leftAt: null })
      .where(eq(memberships.id, sam.membershipId));

    await expect(loadGameBoard(sam.scope, other.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, sam.membershipId));
    expect((await loadGameBoard(kid.scope, shop.id)).rows.map((r) => r.display)).toEqual([
      `Stacker ${String(handle)}`,
    ]);
    await expect(loadGameBoard(sam.scope, shop.id)).rejects.toBeInstanceOf(AppError);
  });

  it("[P4-07] weekly reset Monday 00:00 UK with an injected clock, both DST weeks: a game started Sunday 23:59 counts for its own week", async () => {
    const shop = await makeShop();
    const p = await player(shop, { fullName: "Pat Jones", isAdultConfirmed: true });
    await transaction(p.scope, (tx) => setBoardOptIn(p.scope, true, tx));
    const cases = [
      // [started (Sunday 23:59 London), a moment in its week, the next Monday 00:00 London]
      ["2026-03-29T22:59:00Z", "2026-03-29T12:00:00Z", "2026-03-29T23:00:00Z"],
      ["2026-10-25T23:59:59Z", "2026-10-25T12:00:00Z", "2026-10-26T00:00:00Z"],
    ] as const;
    for (const [startedAt, during, monday] of cases) {
      const at = new Date(startedAt);
      await db()
        .insert(gameSessions)
        .values({
          userId: p.id,
          shopId: shop.id,
          membershipId: p.membershipId,
          startedAt: at,
          ukDay: "2000-01-01",
          weekStart: "2000-01-01",
          status: "scored",
          submittedAt: new Date(at.getTime() + 2 * MIN),
          score: 3,
          gameMs: 2_000,
          drops: [400],
          perfects: 0,
          payloadHash: Buffer.alloc(32, 2),
        });
      expect((await loadGameBoard(p.scope, shop.id, new Date(during))).rows, startedAt).toEqual([
        { rank: 1, display: "Pat J.", score: 3, mine: true },
      ]);
      expect((await loadGameBoard(p.scope, shop.id, new Date(monday))).rows, monday).toEqual([]);
    }
  });
});

describe("[P4-07] the start screen", () => {
  it("[P4-07] each joined shop's reward line facts (offer, eligible / off / team / earned today), plays left, the account's best and the weekly rank (C-306)", async () => {
    const cafe = await rewardShop(5, 10);
    const plain = await makeShop();
    const own = await rewardShop(20, 10);
    const p = await player(cafe);
    await makeMembership(p.id, plain.id);
    await makeMembership(p.id, own.id);
    const staffShops = [own.id];

    const before = await loadGameStart(p.scope, staffShops);
    expect(before).toMatchObject({ best: 0, optedIn: false, playsLeftToday: 10 });
    const byId = (s: typeof before) => new Map(s.shops.map((x) => [x.shopId, x]));
    expect(byId(before).get(cafe.id)).toMatchObject({
      offer: { threshold: 5, bonusGold: 10 },
      status: "eligible",
      weeklyRank: null,
    });
    expect(byId(before).get(plain.id)).toMatchObject({ offer: null, status: "off" });
    expect(byId(before).get(own.id)).toMatchObject({ status: "staff" });

    // A rewarded game over the threshold, then on the board: today's bonus is taken, one play used, ranked #1.
    const s = await openSession(p, cafe, "today", { threshold: 5, bonusGold: 10 });
    expect(await submit(p, claimFor(s))).toMatchObject({ status: "scored", reward: "coming" });
    await transaction(p.scope, (tx) => setBoardOptIn(p.scope, true, tx));
    const after = await loadGameStart(p.scope, staffShops);
    expect(after).toMatchObject({ best: 6, optedIn: true, playsLeftToday: 9 });
    expect(byId(after).get(cafe.id)).toMatchObject({ status: "earned_today", weeklyRank: 1 });
    expect(byId(after).get(plain.id)).toMatchObject({ weeklyRank: null });

    // The kill switch off: no shop offers anything.
    await setFlag("game_rewards", false);
    const off = await loadGameStart(p.scope, staffShops);
    expect(off.shops.every((x) => x.status === "off" && x.offer === null)).toBe(true);
  });

  it("[P4-07] several joined shops: every weekly rank in one transaction (one connection, not one per shop), each equal to the shop's board (P4-B close C3)", async () => {
    const shopsJoined = [await makeShop(), await makeShop(), await makeShop(), await makeShop()];
    const [first, ...rest] = shopsJoined;
    const p = await player(first!, { fullName: "Pat Jones", isAdultConfirmed: true });
    const membershipOf = new Map([[first!.id, p.membershipId]]);
    for (const shop of rest) membershipOf.set(shop.id, (await makeMembership(p.id, shop.id)).id);
    const rival = await player(first!, { fullName: "Rae Smith", isAdultConfirmed: true });
    const rivalIn = new Map([[first!.id, rival.membershipId]]);
    rivalIn.set(shopsJoined[2]!.id, (await makeMembership(rival.id, shopsJoined[2]!.id)).id);
    await transaction(p.scope, (tx) => setBoardOptIn(p.scope, true, tx));
    await transaction(rival.scope, (tx) => setBoardOptIn(rival.scope, true, tx));
    const scored = async (userId: string, shopId: string, membershipId: string, score: number) => {
      const ago = todayAgo(5 * MIN);
      const at = new Date(Date.now() - ago);
      await db()
        .insert(gameSessions)
        .values({
          userId,
          shopId,
          membershipId,
          startedAt: at,
          ukDay: "2000-01-01",
          weekStart: "2000-01-01",
          status: "scored",
          submittedAt: new Date(at.getTime() + ago / 2),
          score,
          gameMs: 2_000 * score,
          drops: [400],
          perfects: 0,
          payloadHash: Buffer.alloc(32, score),
        });
    };
    // Pat scores 3 in the first three shops (none in the fourth); Rae beats Pat in the first and third.
    for (const shop of shopsJoined.slice(0, 3))
      await scored(p.id, shop.id, membershipOf.get(shop.id)!, 3);
    for (const [shopId, m] of rivalIn) await scored(rival.id, shopId, m, 9);

    // The customer's scoped transactions (each opens with its RLS settings, the caller's id among them); the flag
    // read is global configuration, read apart.
    const seen: string[] = [];
    const stop = observeQueries((q, params) => {
      if (q.includes("set_config('app.scope'") && params.includes(p.id)) seen.push(q);
    });
    let start: Awaited<ReturnType<typeof loadGameStart>>;
    try {
      start = await loadGameStart(p.scope, []);
    } finally {
      stop();
    }
    const rankOf = new Map(start.shops.map((x) => [x.shopId, x.weeklyRank]));
    expect(shopsJoined.map((x) => rankOf.get(x.id))).toEqual([2, 1, 2, null]);
    for (const shop of shopsJoined) {
      const board = await loadGameBoard(p.scope, shop.id);
      expect(rankOf.get(shop.id), shop.id).toBe(board.rows.find((r) => r.mine)?.rank ?? null);
    }
    expect(seen).toHaveLength(1);
  });
});

describe("[P4-07] a shop's reward settings", () => {
  it("[P4-07] off by default; saved inside the platform bounds, audited from/to; restricted read-only; a mid-day change applies to later games", async () => {
    const shop = await makeShop();
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    expect(await readGameRewardSettings(owner)).toMatchObject({
      enabled: false,
      threshold: 20,
      bonusGold: 10,
      bounds: { thresholdMin: 5, thresholdMax: 200, bonusMaxGold: 50 },
    });

    const save = (v: { enabled: boolean; threshold: number; bonusGold: number }) =>
      transaction(owner, (tx) => saveGameRewardSettings(owner, v, tx));
    expect(await save({ enabled: true, threshold: 30, bonusGold: 15 })).toEqual({
      enabled: true,
      threshold: 30,
      bonusGold: 15,
    });
    await expect(save({ enabled: true, threshold: 4, bonusGold: 15 })).rejects.toMatchObject({
      code: "VALIDATION",
      fieldErrors: { threshold: [expect.any(String)] },
    });
    await expect(save({ enabled: true, threshold: 30, bonusGold: 51 })).rejects.toMatchObject({
      code: "VALIDATION",
      fieldErrors: { bonusGold: [expect.any(String)] },
    });
    const audits = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "game_reward_settings.update"), eq(auditLogs.entityId, shop.id)),
      );
    expect(audits.map((a) => a.meta)).toEqual([
      {
        from: { enabled: false, threshold: 20, bonusGold: 10 },
        to: { enabled: true, threshold: 30, bonusGold: 15 },
      },
    ]);

    // A game started before a change keeps its start's threshold; one started after gets the new one.
    await makeProgramme(shop.id, 1_000);
    const p = await player(shop);
    const before = await start(p, shop.id);
    await save({ enabled: true, threshold: 40, bonusGold: 15 });
    expect((await sessionRow(before.sessionId))?.threshold).toBe(30);
    expect(await start(p, shop.id)).toMatchObject({ threshold: 40 });

    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, shop.id));
    await expect(save({ enabled: false, threshold: 40, bonusGold: 15 })).rejects.toMatchObject({
      code: "PLAN_RESTRICTED",
    });
  });
});
