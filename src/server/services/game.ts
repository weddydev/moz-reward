import "server-only";
import { createHash } from "node:crypto";
import type {
  GameReward,
  GameShop,
  GameStart,
  GameStartShop,
  SubmitAnswer,
} from "@/features/game/types";
import { CONTENT_SETTING_MESSAGES } from "@/lib/content-settings";
import { implausibleGamePattern } from "@/lib/fraud/rules";
import { boardWeek } from "@/lib/game/board";
import { validatePlay } from "@/lib/game/plausibility";
import {
  type GamePlatformSettings,
  gamePlatformSettingsSchema,
  gameRewardSettingsSchema,
  type GameRewardSettings,
  rewardSnapshot,
  type StartEligibility,
  startEligibility,
} from "@/lib/game/rewards";
import { planAllows } from "@/lib/plan-state";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import type { AdminScope, CustomerScope, ShopReadScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import type { GameFlagReason } from "@/server/jobs/registry";
import { transaction } from "@/server/repos/_base";
import {
  type BoardRow,
  insertGameSession,
  lockOwnGameSession,
  markOwnRewardPending,
  readGameBoard,
  readGameClock,
  readGamePlatformForEdit,
  readGamePlatformSettings,
  readGameShopFacts,
  readOwnBoardRank,
  readOwnGameDay,
  readOwnGameProfile,
  readOwnGameShops,
  readOwnGameStart,
  readShopGameRewardSettings,
  setOwnBoardOptIn,
  settleOwnGameSession,
  updateGamePlatformSettings,
  upsertShopGameRewardSettings,
} from "@/server/repos/game";
import { audit } from "@/server/services/audit";
import { limitContentSettingsSave } from "@/server/services/content-settings-admin";
import { isEnabled } from "@/server/services/flags";
import { assertPlanAllows } from "@/server/services/plan-guard";

/**
 * The Stack the Gold shop picker (P4-06): the customer's joined shops where the PRODUCT §15 matrix allows game
 * rewards (active, expiring, grace and restricted; a suspended or closed shop is left out). The stored status is
 * exact for those two (an admin sets them, no date moves them), and a lapsing plan only moves between states
 * that both allow it, so no plan read is needed here. P4-07 checks the effective status again when a rewarded
 * game starts.
 */
export async function loadGameShops(scope: CustomerScope, tx?: Transaction): Promise<GameShop[]> {
  const rows = await readOwnGameShops(scope, tx);
  return rows
    .filter((r) => planAllows("game-reward", r.status))
    .map((r) => ({ shopId: r.shopId, name: r.name, logoUrl: r.logoUrl }));
}

const isRefusal = (err: unknown): boolean => pgError(err).code === PG.INSUFFICIENT_PRIVILEGE;

/**
 * The start screen (P4-07 plan §4): the picker's shops, each with its reward line facts (the same rules a start
 * applies: kill switch, the shop's switch, team, today's bonus, the daily number; the database still decides at
 * start) and, for a player on the board, this week's rank (C-306). A shop the board refuses (left since the list
 * was read) shows no rank. Every read runs in turn in one transaction (one pooled connection, however many shops
 * were joined; P4-B close C3); each rank comes from the `game_board` definer itself, so it is the board's rank.
 */
export async function loadGameStart(
  scope: CustomerScope,
  staffShopIds: readonly string[],
  now: Date = new Date(),
): Promise<GameStart> {
  const week = boardWeek(now);
  const rewardsOn = await isEnabled("game_rewards");
  const { shops, facts, platform, profile, ranks } = await transaction(scope, async (tx) => {
    const shops = await loadGameShops(scope, tx);
    const facts = await readOwnGameStart(scope, tx);
    const platform = await readGamePlatformSettings(scope, tx);
    const profile = await readOwnGameProfile(scope, tx);
    const ranks: (number | null)[] = [];
    // In a savepoint each: a refusal (left the shop since the list was read) is no rank, the rest goes on.
    for (const s of shops)
      ranks.push(profile.boardOptIn ? await readOwnBoardRank(scope, s.shopId, week, tx) : null);
    return { shops, facts, platform, profile, ranks };
  });
  const byShop = new Map(facts.shops.map((f) => [f.shopId, f]));
  return {
    best: profile.bestScore,
    optedIn: profile.boardOptIn,
    playsLeftToday: Math.max(0, platform.eligiblePlaysPerDay - facts.eligibleToday),
    shops: shops.map((s, i) => {
      const f = byShop.get(s.shopId);
      const status = startEligibility({
        rewardsOn,
        shopEnabled: f?.enabled ?? false,
        isStaff: staffShopIds.includes(s.shopId),
        earnedToday: f?.earnedToday ?? false,
        eligibleToday: facts.eligibleToday,
        cap: platform.eligiblePlaysPerDay,
      });
      const offer =
        status !== "off" && f?.threshold != null && f.bonusGold != null
          ? rewardSnapshot({ threshold: f.threshold, bonusGold: f.bonusGold }, platform)
          : null;
      return { ...s, offer, status, weeklyRank: ranks[i] ?? null };
    }),
  };
}

/** The whole game is hidden while paused (the route is not found; so is every action). */
async function assertGameOn(): Promise<void> {
  if (await isEnabled("game_paused")) throw new AppError("NOT_FOUND");
}

// ── start ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type StartedGame = {
  sessionId: string;
  seed: number;
  /** A rewarded play (the database decided). */
  eligible: boolean;
  /** What the start screen says: practice (no shop), or why this play is or isn't rewarded. */
  reason: StartEligibility | "practice";
  /** Rewarded plays left today across every shop (UK day), after this start. */
  playsLeftToday: number;
  /** The snapshot a rewarded play keeps: reach `threshold` for `bonusGold`. */
  threshold: number | null;
  bonusGold: number | null;
};

/**
 * Starts a game (P4-07 plan §3). Practice (`shopId` null) gets a session too, so the best is kept across devices; it
 * never earns and is on no board. For a shop: a current membership (else FORBIDDEN) of a shop whose status allows
 * game rewards (PRODUCT §15, C-143: restricted yes; suspended and closed PLAN_RESTRICTED). For a shop the status the
 * matrix reads is the stored one: the two states that refuse are admin-held (no date moves them) and every dated
 * state allows it, so the effective status gives the same answer (DECISIONS). A reward is asked for only when the
 * kill switch and the shop's switch are on and the caller isn't on that shop's team (MUST 3); the database decides
 * anyway (guard: kill switch, shop switch, team, today's bonus earned, the daily number) and supersedes the
 * caller's open game.
 */
export async function startGameSession(
  scope: CustomerScope,
  input: { shopId: string | null; staffShopIds: readonly string[] },
  tx: Transaction,
): Promise<StartedGame> {
  await assertGameOn();
  const platform = await readGamePlatformSettings(scope, tx);
  const shop = input.shopId ? await readGameShopFacts(scope, input.shopId, tx) : null;
  if (input.shopId) {
    if (!shop) throw new AppError("FORBIDDEN");
    if (!planAllows("game-reward", shop.status)) throw new AppError("PLAN_RESTRICTED");
  }
  const rewardsOn = await isEnabled("game_rewards");
  const isStaff = !!input.shopId && input.staffShopIds.includes(input.shopId);
  const wantsReward = !!shop && rewardsOn && shop.rewardsEnabled && !isStaff;
  let row;
  try {
    row = await insertGameSession(scope, { shopId: input.shopId, wantsReward }, tx);
  } catch (err) {
    if (isRefusal(err)) throw new AppError("FORBIDDEN");
    throw err;
  }
  const day = await readOwnGameDay(scope, row.membershipId, tx);
  const playsLeftToday = Math.max(0, platform.eligiblePlaysPerDay - day.eligibleToday);
  let reason: StartedGame["reason"] = "practice";
  if (shop) {
    if (row.eligible) reason = "eligible";
    else {
      const why = startEligibility({
        rewardsOn,
        shopEnabled: shop.rewardsEnabled,
        isStaff,
        earnedToday: day.earnedToday,
        eligibleToday: day.eligibleToday,
        cap: platform.eligiblePlaysPerDay,
      });
      // The database refused for a reason the caller can't see (a deactivated team role): no reward, plainly.
      reason = why === "eligible" ? "off" : why;
    }
  }
  return {
    sessionId: row.id,
    seed: row.seed,
    eligible: row.eligible,
    reason,
    playsLeftToday,
    threshold: row.threshold,
    bonusGold: row.bonusGold,
  };
}

// ── submit ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type ScoreClaim = {
  sessionId: string;
  seed: number;
  score: number;
  drops: readonly number[];
};

export type { GameReward, GameStart, GameStartShop, SubmitAnswer };

/** sha-256 of the canonical submission: an identical network retry gets the stored result. */
export const scoreHash = (c: ScoreClaim): Buffer =>
  createHash("sha256")
    .update(JSON.stringify([c.sessionId.toLowerCase(), c.seed, c.score, c.drops]))
    .digest();

const sum = (drops: readonly number[]): number => drops.reduce((a, d) => a + d, 0);

async function flagScore(
  scope: CustomerScope,
  tx: Transaction,
  input: { sessionId: string | null; ukDay: string; reason: GameFlagReason; claim: ScoreClaim },
): Promise<void> {
  // W7 (C-327): Google Play's review account raises no fraud flag or alert.
  if (scope.userId === REVIEW_USER_ID) return;
  await writeOutbox(scope, tx, "fraud", "game-flag", {
    sessionId: input.sessionId,
    ukDay: input.ukDay,
    reason: input.reason,
    score: input.claim.score,
    gameMs: Math.round(sum(input.claim.drops)),
    drops: input.claim.drops.length,
  });
}

async function scoredAnswer(
  scope: CustomerScope,
  tx: Transaction,
  s: { shopId: string | null; weekStart: string; score: number },
  reward: GameReward,
): Promise<SubmitAnswer> {
  const profile = await readOwnGameProfile(scope, tx);
  let weeklyRank: number | null = null;
  // A player who left the shop since the start has no board (null); the score still stands.
  if (s.shopId && profile.boardOptIn && s.score >= 1)
    weeklyRank = await readOwnBoardRank(scope, s.shopId, s.weekStart, tx);
  return { status: "scored", score: s.score, best: profile.bestScore, weeklyRank, reward };
}

/** The reward line of a stored rewarded game (an identical retry): what the first answer said, as far as known. */
function storedReward(s: {
  shopId: string | null;
  eligible: boolean;
  threshold: number | null;
  score: number;
  rewardStatus: string | null;
}): GameReward {
  if (!s.shopId) return "practice";
  if (!s.eligible || s.threshold === null) return null;
  if (s.score < s.threshold) return "below_threshold";
  if (s.rewardStatus === "pending" || s.rewardStatus === "paid") return "coming";
  return s.rewardStatus === "refused" ? null : "already_today";
}

/**
 * Submits a score (P4-07 plan §3). The session is the caller's own (RLS) and locked; an identical retry returns the
 * stored result (no flag, no second reward); anything else on a used session, an unknown session or a seed the
 * session didn't issue is refused and flagged. An open session is checked (`validatePlay`, server times: the
 * database's clock) and scored or rejected once. A rewarded game at its threshold waits for the worker (`pending`,
 * one per shop per UK day: a second reads "already earned today").
 */
export async function submitGameScore(
  scope: CustomerScope,
  claim: ScoreClaim,
  tx: Transaction,
): Promise<SubmitAnswer> {
  await assertGameOn();
  const hash = scoreHash(claim);
  const s = await lockOwnGameSession(scope, claim.sessionId, tx);
  if (!s) {
    const { ukDay } = await readGameClock(scope, tx);
    await flagScore(scope, tx, { sessionId: null, ukDay, reason: "unknown_session", claim });
    return { status: "unverified" };
  }
  if (s.status === "superseded") return { status: "superseded" };
  if (s.status === "scored" || s.status === "rejected") {
    if (s.payloadHash?.equals(hash)) {
      if (s.status === "rejected" || s.score === null) return { status: "unverified" };
      return scoredAnswer(
        scope,
        tx,
        { ...s, score: s.score },
        storedReward({ ...s, score: s.score }),
      );
    }
    await flagScore(scope, tx, { sessionId: s.id, ukDay: s.ukDay, reason: "resubmitted", claim });
    return { status: "unverified" };
  }
  const gameMs = Math.round(sum(claim.drops));
  const reject = async (reason: Exclude<GameFlagReason, "unknown_session" | "resubmitted">) => {
    await settleOwnGameSession(
      scope,
      s.id,
      {
        status: "rejected",
        reason,
        score: claim.score,
        gameMs,
        drops: claim.drops,
        payloadHash: hash,
      },
      tx,
    );
    await flagScore(scope, tx, { sessionId: s.id, ukDay: s.ukDay, reason, claim });
    return { status: "unverified" } as const;
  };
  if (claim.seed !== s.seed) return reject("seed_mismatch");
  const verdict = validatePlay(claim, { startedAt: s.startedMs, now: s.nowMs });
  if (!verdict.ok) return reject(verdict.reason);
  await settleOwnGameSession(
    scope,
    s.id,
    {
      status: "scored",
      score: verdict.score,
      gameMs,
      drops: claim.drops,
      perfects: verdict.perfects,
      payloadHash: hash,
    },
    tx,
  );
  // P4-08 rule 8: a suspicious perfect-drop pattern is looked at by the worker after commit (the score stands).
  if (
    scope.userId !== REVIEW_USER_ID &&
    implausibleGamePattern({ perfects: verdict.perfects, drops: claim.drops.length })
  ) {
    await writeOutbox(scope, tx, "fraud", "game-score-check", { sessionId: s.id });
  }
  let reward: GameReward = s.shopId ? null : "practice";
  if (s.eligible && s.threshold !== null) {
    if (verdict.score < s.threshold) reward = "below_threshold";
    else if (await markOwnRewardPending(scope, s.id, tx)) {
      await writeOutbox(scope, tx, "game", "reward-pay", { sessionId: s.id });
      reward = "coming";
    } else reward = "already_today";
  }
  return scoredAnswer(scope, tx, { ...s, score: verdict.score }, reward);
}

// ── the board ──────────────────────────────────────────────────────────────────────────────────────────────────

export type GameBoard = { week: string; optedIn: boolean; rows: BoardRow[] };

/**
 * A shop's weekly board for one of its current members (the definer refuses anyone else: FORBIDDEN). The week is
 * the London Monday of `now`; at most 50 rows plus the caller's own (opted in only). Never cached with the caller's
 * row in it (design check LOW 15).
 */
export async function loadGameBoard(
  scope: CustomerScope,
  shopId: string,
  now: Date = new Date(),
): Promise<GameBoard> {
  await assertGameOn();
  const week = boardWeek(now);
  try {
    const [rows, profile] = await Promise.all([
      readGameBoard(scope, shopId, week),
      readOwnGameProfile(scope),
    ]);
    return { week, optedIn: profile.boardOptIn, rows };
  } catch (err) {
    if (isRefusal(err)) throw new AppError("FORBIDDEN");
    throw err;
  }
}

/**
 * "Show me on leaderboards" (opt-in, off by default; COMPLIANCE §7). The database stamps `opted_in_at` (the consent
 * record with the audit row); switching off takes the player off every board at once (the definer reads it live).
 * Audited only when it changes.
 */
export async function setBoardOptIn(
  scope: CustomerScope,
  on: boolean,
  tx: Transaction,
): Promise<{ optedIn: boolean; handle: number }> {
  await assertGameOn();
  const { before, handle } = await setOwnBoardOptIn(scope, on, tx);
  if (before !== on) {
    await audit(tx, {
      actor: scope,
      action: on ? "game_board.opt_in" : "game_board.opt_out",
      entity: "user",
      entityId: scope.userId,
    });
  }
  return { optedIn: on, handle };
}

// ── a shop's reward settings ───────────────────────────────────────────────────────────────────────────────────

export type GameRewardSettingsView = GameRewardSettings & {
  /** The platform's bounds the form states (threshold range, bonus maximum). */
  bounds: { thresholdMin: number; thresholdMax: number; bonusMaxGold: number };
};

/** The Loyalty page card's values (the team reads; the owner saves). */
export async function readGameRewardSettings(
  scope: ShopReadScope,
): Promise<GameRewardSettingsView> {
  const [settings, platform] = await Promise.all([
    readShopGameRewardSettings(scope),
    readGamePlatformSettings(scope),
  ]);
  return {
    ...settings,
    bounds: {
      thresholdMin: platform.thresholdMin,
      thresholdMax: platform.thresholdMax,
      bonusMaxGold: platform.bonusMaxGold,
    },
  };
}

/**
 * Loyalty programme → Stack the Gold rewards → Save (owner; read-only while the plan pauses edits, P2-10). On: a
 * threshold and bonus inside the platform's bounds (zod; the database's CHECKs too). Audited with from/to when it
 * changes. Applies to games started afterwards (each session keeps its start's snapshot).
 */
export async function saveGameRewardSettings(
  scope: ShopScope,
  input: GameRewardSettings,
  tx: Transaction,
  now: Date = new Date(),
): Promise<GameRewardSettings> {
  await assertPlanAllows(scope, tx, "dashboard-edit", now);
  const platform = await readGamePlatformSettings(scope, tx);
  const parsed = gameRewardSettingsSchema(platform).safeParse(input);
  if (!parsed.success) throw validationError(parsed.error);
  const before = await readShopGameRewardSettings(scope, tx);
  const next = parsed.data;
  await upsertShopGameRewardSettings(scope, next, tx);
  const changed =
    before.enabled !== next.enabled ||
    before.threshold !== next.threshold ||
    before.bonusGold !== next.bonusGold;
  if (changed) {
    await audit(tx, {
      actor: scope,
      action: "game_reward_settings.update",
      entity: "shop",
      entityId: scope.shopId,
      meta: { from: before, to: next },
    });
  }
  return next;
}

// ── the platform's settings (Content settings card, P4-09) ─────────────────────────────────────────────────────

export type GamePlatformSettingsCard = GamePlatformSettings & {
  version: string;
  editable: boolean;
};

/** The card's values: the platform row and its version. Owner and moderator read; the owner alone saves. */
// admin-scope: the platform's single game settings row, no shop or person data
export async function readGamePlatformSettingsCard(
  scope: AdminScope,
): Promise<GamePlatformSettingsCard> {
  if (scope.role !== "owner" && scope.role !== "moderator") throw new AppError("FORBIDDEN");
  const row = await readGamePlatformForEdit(scope);
  return { ...row, editable: scope.role === "owner" };
}

/**
 * Content settings → Stack the Gold → Save (P4-09 plan §4; admin owner only, no step-up: NOTE 14). Walls: the
 * action's requireAdminRole(['owner']), the check here, `gamePlatformSettingsSchema` (VALIDATION, nothing saved), the
 * shared 60-an-hour Content settings limit (fails closed), the row lock and version check (CONFLICT "Changed
 * elsewhere"), then the column grant, RLS (owner only) and the CHECK (0121). Audited with from/to. Not cached: the
 * next game start reads the new row. A shop's settings outside new bounds are clamped where they are used
 * (`rewardSnapshot`, `payableBonus`), and a shop saving "off" is still checked against the static bounds only.
 */
// admin-scope: an audited change of the platform's single game settings row, owner only
export async function saveGamePlatformSettings(
  scope: AdminScope,
  input: { settings: unknown; baseUpdatedAt: string; ip: string },
): Promise<GamePlatformSettings & { version: string }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const parsed = gamePlatformSettingsSchema.safeParse(input.settings);
  if (!parsed.success) throw validationError(parsed.error);
  const next = parsed.data;
  await limitContentSettingsSave(scope);
  return transaction(scope, async (tx) => {
    const { version: fromVersion, ...from } = await readGamePlatformForEdit(scope, tx, true);
    if (fromVersion !== input.baseUpdatedAt) {
      throw new AppError("CONFLICT", CONTENT_SETTING_MESSAGES.conflict);
    }
    const version = await updateGamePlatformSettings(scope, next, tx);
    if (version === undefined) throw new AppError("FORBIDDEN");
    await audit(tx, {
      actor: scope,
      action: "game.platform_settings_update",
      entity: "game_platform_settings",
      entityId: null,
      meta: { from, to: next, fromUpdatedAt: fromVersion, toUpdatedAt: version },
      ip: input.ip,
    });
    return { ...next, version };
  });
}
