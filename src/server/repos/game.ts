import "server-only";
import { type AnyColumn, and, asc, eq, isNull, type SQL, sql } from "drizzle-orm";
import {
  GAME_PLATFORM_DEFAULTS,
  GAME_REWARD_SUGGESTED,
  type GamePlatformSettings,
  type GameRewardSettings,
} from "@/lib/game/rewards";
import type { GameRejectReason, GameRewardStatus, GameSessionStatus } from "@/lib/game/sessions";
import type { MilestonePercent } from "@/lib/loyalty/programme";
import type { ShopStatus } from "@/lib/plan-state";
import { LONDON_TZ } from "@/lib/time";
import type {
  AdminScope,
  CustomerScope,
  ShopReadScope,
  ShopScope,
  SystemScope,
} from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import {
  gamePlatformSettings,
  gameProfiles,
  gameRewardSettings,
  gameSessions,
  ledgerEntries,
  memberships,
  rewards,
  shops,
} from "@/server/db/schema";
import { inShop, ownedBy, withScope } from "./_base";
import { settingVersionOf } from "./content-settings";

/** Today in the UK by the database's clock (server times only). */
const LONDON_TODAY = sql`(now() AT TIME ZONE ${LONDON_TZ})::date`;

export type GameShopRow = {
  shopId: string;
  name: string;
  logoUrl: string | null;
  status: ShopStatus;
};

/**
 * The shops a customer may pick in Stack the Gold (P4-06): their own current memberships (left ones excluded) with
 * each shop's public name, logo and stored status. Customer scope + RLS: only their own rows. The service filters
 * by the PRODUCT §15 matrix.
 */
export async function readOwnGameShops(
  scope: CustomerScope,
  tx?: Transaction,
): Promise<GameShopRow[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({
          shopId: shops.id,
          name: shops.name,
          tradingName: shops.tradingName,
          logoUrl: shops.logoUrl,
          status: shops.status,
        })
        .from(memberships)
        .innerJoin(shops, eq(shops.id, memberships.shopId))
        .where(and(ownedBy(memberships.userId, scope), isNull(memberships.leftAt)))
        // FOLLOWUPS 306: by the name the picker shows (the trading name when the shop has one).
        .orderBy(asc(sql`coalesce(${shops.tradingName}, ${shops.name})`)),
    tx,
  );
  return rows.map((r) => ({
    shopId: r.shopId,
    name: r.tradingName ?? r.name,
    logoUrl: r.logoUrl,
    status: r.status,
  }));
}

// ── P4-07: sessions, scores, the board and reward settings (plan docs/plans/p4-07.md §3–§5) ─────────────────────

/** A session as the start answers it (the database decided every field but the shop and the wish to earn). */
export type StartedSession = {
  id: string;
  seed: number;
  membershipId: string | null;
  eligible: boolean;
  threshold: number | null;
  bonusGold: number | null;
  ukDay: string;
  weekStart: string;
};

/**
 * Starts the caller's game (customer scope). Raw SQL: the INSERT grant names three columns (KI-78), and the guard
 * (`game_session_begin`) supersedes the caller's open game, finds the membership and decides eligibility, the slot
 * and the snapshot. A non-member, blocked or erased caller is refused by the database (42501).
 */
export async function insertGameSession(
  scope: CustomerScope,
  input: { shopId: string | null; wantsReward: boolean },
  tx: Transaction,
): Promise<StartedSession> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<StartedSession>(sql`
        INSERT INTO game_sessions (user_id, shop_id, eligible)
        VALUES (${scope.userId}::uuid, ${input.shopId}::uuid, ${input.wantsReward})
        RETURNING id, seed, membership_id AS "membershipId", eligible, threshold, bonus_gold AS "bonusGold",
                  uk_day::text AS "ukDay", week_start::text AS "weekStart"`),
    tx,
  );
  const [row] = [...rows];
  if (!row) throw new Error("game session insert returned no row");
  return row;
}

/** What the start needs about a shop the caller plays for: their current membership, its status and settings. */
export type GameShopFacts = {
  membershipId: string;
  name: string;
  status: ShopStatus;
  rewardsEnabled: boolean;
};

export async function readGameShopFacts(
  scope: CustomerScope,
  shopId: string,
  tx: Transaction,
): Promise<GameShopFacts | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          membershipId: memberships.id,
          name: shops.name,
          tradingName: shops.tradingName,
          status: shops.status,
          rewardsEnabled: gameRewardSettings.enabled,
        })
        .from(memberships)
        .innerJoin(shops, eq(shops.id, memberships.shopId))
        .leftJoin(gameRewardSettings, eq(gameRewardSettings.shopId, memberships.shopId))
        .where(
          and(
            ownedBy(memberships.userId, scope),
            eq(memberships.shopId, shopId),
            isNull(memberships.leftAt),
          ),
        )
        .limit(1),
    tx,
  );
  if (!row) return null;
  return {
    membershipId: row.membershipId,
    name: row.tradingName ?? row.name,
    status: row.status,
    rewardsEnabled: row.rewardsEnabled ?? false,
  };
}

/** The platform's single row (every signed-in scope reads it; the worker too). */
export async function readGamePlatformSettings(
  scope: CustomerScope | ShopReadScope | SystemScope,
  tx?: Transaction,
): Promise<GamePlatformSettings> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          eligiblePlaysPerDay: gamePlatformSettings.eligiblePlaysPerDay,
          bonusMaxGold: gamePlatformSettings.bonusMaxGold,
          thresholdMin: gamePlatformSettings.thresholdMin,
          thresholdMax: gamePlatformSettings.thresholdMax,
        })
        .from(gamePlatformSettings)
        .limit(1),
    tx,
  );
  return row ?? GAME_PLATFORM_DEFAULTS;
}

const PLATFORM_FIELDS = {
  eligiblePlaysPerDay: gamePlatformSettings.eligiblePlaysPerDay,
  bonusMaxGold: gamePlatformSettings.bonusMaxGold,
  thresholdMin: gamePlatformSettings.thresholdMin,
  thresholdMax: gamePlatformSettings.thresholdMax,
  version: settingVersionOf(gamePlatformSettings.updatedAt),
};

/**
 * The platform row with its version (`updated_at` to the microsecond, UTC) for the Content settings card; `lock`
 * takes it `FOR UPDATE` for a save. admin-scope: the platform's single settings row, no shop or person data.
 */
export async function readGamePlatformForEdit(
  scope: AdminScope,
  tx?: Transaction,
  lock = false,
): Promise<GamePlatformSettings & { version: string }> {
  const [row] = await withScope(
    scope,
    (q) => {
      const query = q.select(PLATFORM_FIELDS).from(gamePlatformSettings).limit(1);
      return lock ? query.for("update") : query;
    },
    tx,
  );
  if (!row)
    throw new Error("readGamePlatformForEdit: the platform row is missing (0121 inserts it)");
  return row;
}

/**
 * Saves the platform row and returns its new version (undefined: no row updated, which RLS makes so for every role
 * but the admin owner). The column grant (0121) is the only write moz_app has; the CHECK repeats the bounds; the
 * stamp trigger sets `updated_by`. admin-scope: an audited write of the platform's single settings row.
 */
export async function updateGamePlatformSettings(
  scope: AdminScope,
  next: GamePlatformSettings,
  tx: Transaction,
): Promise<string | undefined> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(gamePlatformSettings)
        .set({
          eligiblePlaysPerDay: next.eligiblePlaysPerDay,
          bonusMaxGold: next.bonusMaxGold,
          thresholdMin: next.thresholdMin,
          thresholdMax: next.thresholdMax,
        })
        .where(eq(gamePlatformSettings.id, true))
        .returning({ version: PLATFORM_FIELDS.version }),
    tx,
  );
  return row?.version;
}

/** The caller's rewarded plays today (UK day, counted at start) and whether today's bonus at a membership is taken. */
export async function readOwnGameDay(
  scope: CustomerScope,
  membershipId: string | null,
  tx: Transaction,
): Promise<{ eligibleToday: number; earnedToday: boolean }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ eligibleToday: number; earnedToday: boolean }>(sql`
        SELECT count(*) FILTER (WHERE s.eligible)::int AS "eligibleToday",
               coalesce(bool_or(s.membership_id = ${membershipId}::uuid
                                AND s.reward_status IN ('pending', 'paid')), false) AS "earnedToday"
          FROM game_sessions s
         WHERE s.user_id = ${scope.userId}::uuid
           AND s.uk_day = ${LONDON_TODAY}`),
    tx,
  );
  const [row] = [...rows];
  return { eligibleToday: row?.eligibleToday ?? 0, earnedToday: row?.earnedToday ?? false };
}

/** A session as a submit reads it, locked, with the database's clock (server times only). */
export type LockedSession = {
  id: string;
  shopId: string | null;
  membershipId: string | null;
  seed: number;
  status: GameSessionStatus;
  eligible: boolean;
  threshold: number | null;
  score: number | null;
  payloadHash: Buffer | null;
  rewardStatus: GameRewardStatus | null;
  ukDay: string;
  weekStart: string;
  startedMs: number;
  nowMs: number;
};

const epochMs = (col: SQL | AnyColumn) => sql<number>`(extract(epoch FROM ${col}) * 1000)::float8`;

/** The caller's own session, locked (RLS: another user's id reads as none). */
export async function lockOwnGameSession(
  scope: CustomerScope,
  sessionId: string,
  tx: Transaction,
): Promise<LockedSession | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: gameSessions.id,
          shopId: gameSessions.shopId,
          membershipId: gameSessions.membershipId,
          seed: gameSessions.seed,
          status: gameSessions.status,
          eligible: gameSessions.eligible,
          threshold: gameSessions.threshold,
          score: gameSessions.score,
          payloadHash: gameSessions.payloadHash,
          rewardStatus: gameSessions.rewardStatus,
          ukDay: gameSessions.ukDay,
          weekStart: gameSessions.weekStart,
          startedMs: epochMs(gameSessions.startedAt),
          nowMs: epochMs(sql`now()`),
        })
        .from(gameSessions)
        .where(and(eq(gameSessions.id, sessionId), ownedBy(gameSessions.userId, scope)))
        .limit(1)
        .for("update"),
    tx,
  );
  return row ?? null;
}

/** The database's clock and UK day (a submit for a session the caller doesn't have still flags the right day). */
export async function readGameClock(
  scope: CustomerScope,
  tx: Transaction,
): Promise<{ ukDay: string }> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ ukDay: string }>(sql`SELECT (${LONDON_TODAY})::text AS "ukDay"`),
    tx,
  );
  const [row] = [...rows];
  if (!row) throw new Error("no clock");
  return row;
}

/** The one transition of an open session (the guard stamps `submitted_at` and allows it once). */
export async function settleOwnGameSession(
  scope: CustomerScope,
  sessionId: string,
  result:
    | {
        status: "scored";
        score: number;
        gameMs: number;
        drops: readonly number[];
        perfects: number;
        payloadHash: Buffer;
      }
    | {
        status: "rejected";
        reason: GameRejectReason;
        score: number;
        gameMs: number;
        drops: readonly number[];
        payloadHash: Buffer;
      },
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(gameSessions)
        .set(
          result.status === "scored"
            ? {
                status: "scored",
                score: result.score,
                gameMs: result.gameMs,
                drops: [...result.drops],
                perfects: result.perfects,
                payloadHash: result.payloadHash,
              }
            : {
                status: "rejected",
                rejectReason: result.reason,
                score: result.score,
                gameMs: result.gameMs,
                drops: [...result.drops],
                payloadHash: result.payloadHash,
              },
        )
        .where(and(eq(gameSessions.id, sessionId), ownedBy(gameSessions.userId, scope))),
    tx,
  );
}

/**
 * Marks a scored rewarded game's bonus as waiting for the worker, in a savepoint: the partial unique index allows one
 * pending or paid bonus per membership per UK day, so a second one (a parallel submit) reads false and the score stays.
 */
export async function markOwnRewardPending(
  scope: CustomerScope,
  sessionId: string,
  tx: Transaction,
): Promise<boolean> {
  return withScope(
    scope,
    async (q) => {
      try {
        await q.transaction(async (sp) => {
          await sp
            .update(gameSessions)
            .set({ rewardStatus: "pending" })
            .where(and(eq(gameSessions.id, sessionId), ownedBy(gameSessions.userId, scope)));
        });
        return true;
      } catch (err) {
        const { code, constraint } = pgError(err);
        if (code === PG.UNIQUE_VIOLATION && constraint === "game_sessions_reward_day_uq")
          return false;
        throw err;
      }
    },
    tx,
  );
}

export type GameProfile = { boardOptIn: boolean; handle: number | null; bestScore: number };

/** The caller's game profile (none yet: off, no handle, best 0). */
export async function readOwnGameProfile(
  scope: CustomerScope,
  tx?: Transaction,
): Promise<GameProfile> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          boardOptIn: gameProfiles.boardOptIn,
          handle: gameProfiles.handle,
          bestScore: gameProfiles.bestScore,
        })
        .from(gameProfiles)
        .where(ownedBy(gameProfiles.userId, scope))
        .limit(1),
    tx,
  );
  return row ?? { boardOptIn: false, handle: null, bestScore: 0 };
}

/**
 * Switches the caller's board opt-in (raw SQL: the INSERT grant names two columns, KI-78; the guard stamps
 * `opted_in_at`). Returns the value before, so the caller audits only a change.
 */
export async function setOwnBoardOptIn(
  scope: CustomerScope,
  on: boolean,
  tx: Transaction,
): Promise<{ before: boolean; handle: number }> {
  const before = await readOwnGameProfile(scope, tx);
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ handle: number }>(sql`
        INSERT INTO game_profiles (user_id, board_opt_in) VALUES (${scope.userId}::uuid, ${on})
        ON CONFLICT (user_id) DO UPDATE SET board_opt_in = EXCLUDED.board_opt_in
        RETURNING handle`),
    tx,
  );
  const [row] = [...rows];
  if (!row) throw new Error("game profile upsert returned no row");
  return { before: before.boardOptIn, handle: row.handle };
}

export type BoardRow = { rank: number; display: string; score: number; mine: boolean };

/** A shop's weekly board through the `game_board` definer (members of the shop only: 42501 otherwise). */
export async function readGameBoard(
  scope: CustomerScope,
  shopId: string,
  week: string,
  tx?: Transaction,
): Promise<BoardRow[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<BoardRow>(
        sql`SELECT rank, display, score, mine FROM public.game_board(${shopId}::uuid, ${week}::date)`,
      ),
    tx,
  );
  return [...rows];
}

/** A shop's reward settings as its team reads them (none saved yet: off, the suggested values). */
export async function readShopGameRewardSettings(
  scope: ShopReadScope,
  tx?: Transaction,
): Promise<GameRewardSettings> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          enabled: gameRewardSettings.enabled,
          threshold: gameRewardSettings.threshold,
          bonusGold: gameRewardSettings.bonusGold,
        })
        .from(gameRewardSettings)
        .where(inShop(gameRewardSettings.shopId, scope))
        .limit(1),
    tx,
  );
  return (
    row ?? {
      enabled: false,
      threshold: GAME_REWARD_SUGGESTED.threshold,
      bonusGold: GAME_REWARD_SUGGESTED.bonusGold,
    }
  );
}

/** Saves the owner's settings (raw SQL: column grants, KI-78; RLS and the stamp trigger keep it to their own shop). */
export async function upsertShopGameRewardSettings(
  scope: ShopScope,
  next: GameRewardSettings,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(sql`
        INSERT INTO game_reward_settings (shop_id, enabled, threshold, bonus_gold)
        VALUES (${scope.shopId}::uuid, ${next.enabled}, ${next.threshold}, ${next.bonusGold})
        ON CONFLICT (shop_id) DO UPDATE
          SET enabled = EXCLUDED.enabled, threshold = EXCLUDED.threshold, bonus_gold = EXCLUDED.bonus_gold`),
    tx,
  );
}

// ── the worker's side (moz_worker): settling a pending bonus ──────────────────────────────────────────────────

export type PendingReward = {
  id: string;
  userId: string;
  shopId: string;
  membershipId: string;
  seed: number;
  score: number;
  drops: number[];
  bonusGold: number;
  ukDay: string;
};

/** The producer's own pending bonus, locked (null: gone, someone else's, or already settled). */
export async function lockPendingReward(
  scope: SystemScope,
  input: { sessionId: string; userId: string },
  tx: Transaction,
): Promise<PendingReward | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: gameSessions.id,
          userId: gameSessions.userId,
          shopId: gameSessions.shopId,
          membershipId: gameSessions.membershipId,
          seed: gameSessions.seed,
          score: gameSessions.score,
          drops: gameSessions.drops,
          bonusGold: gameSessions.bonusGold,
          ukDay: gameSessions.ukDay,
        })
        .from(gameSessions)
        .where(
          and(
            eq(gameSessions.id, input.sessionId),
            eq(gameSessions.userId, input.userId),
            eq(gameSessions.status, "scored"),
            eq(gameSessions.rewardStatus, "pending"),
          ),
        )
        .limit(1)
        .for("update"),
    tx,
  );
  if (
    !row?.shopId ||
    !row.membershipId ||
    row.score === null ||
    !row.drops ||
    row.bonusGold === null
  )
    return null;
  return {
    ...row,
    shopId: row.shopId,
    membershipId: row.membershipId,
    score: row.score,
    drops: row.drops,
    bonusGold: row.bonusGold,
  };
}

/** Why a player may not be paid now (MUST 3): blocked, erased, or on the shop's team (any role, active or not). */
export async function rewardPartyFacts(
  scope: SystemScope,
  input: { userId: string; shopId: string },
  tx: Transaction,
): Promise<{ blocked: boolean; erased: boolean; staff: boolean }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ blocked: boolean; erased: boolean; staff: boolean }>(sql`
        SELECT coalesce(u.blocked_at IS NOT NULL, true) AS blocked,
               (coalesce(u.erased_at IS NOT NULL, true)
                OR EXISTS (SELECT 1 FROM customer_profiles c WHERE c.user_id = ${input.userId}::uuid
                             AND c.erased_at IS NOT NULL)) AS erased,
               EXISTS (SELECT 1 FROM shop_staff t WHERE t.shop_id = ${input.shopId}::uuid
                         AND t.user_id = ${input.userId}::uuid) AS staff
          FROM (SELECT 1) one
          LEFT JOIN users u ON u.id = ${input.userId}::uuid`),
    tx,
  );
  const [row] = [...rows];
  return row ?? { blocked: true, erased: true, staff: false };
}

export type GameMembership = {
  id: string;
  userId: string;
  joinedAt: Date;
  leftAt: Date | null;
  progressGold: number;
  ingotsCompleted: number;
  ingotStartedAt: Date | null;
  milestonesReached: MilestonePercent[];
  goldShortfall: number;
  tier: (typeof memberships.$inferSelect)["tier"];
  streakWeeks: number;
  streakLastWeekStart: string | null;
};

/** The membership a bonus goes to, locked (an approval on the same member waits). */
export async function lockGameMembership(
  scope: SystemScope,
  membershipId: string,
  tx: Transaction,
): Promise<GameMembership | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: memberships.id,
          userId: memberships.userId,
          joinedAt: memberships.joinedAt,
          leftAt: memberships.leftAt,
          progressGold: memberships.progressGold,
          ingotsCompleted: memberships.ingotsCompleted,
          ingotStartedAt: memberships.ingotStartedAt,
          milestonesReached: memberships.milestonesReached,
          goldShortfall: memberships.goldShortfall,
          tier: memberships.tier,
          streakWeeks: memberships.streakWeeks,
          streakLastWeekStart: memberships.streakLastWeekStart,
        })
        .from(memberships)
        .where(eq(memberships.id, membershipId))
        .limit(1)
        .for("update"),
    tx,
  );
  if (!row) return null;
  return { ...row, milestonesReached: row.milestonesReached as MilestonePercent[] };
}

/**
 * The `bonus_game` row: once per membership per UK day by its idempotency key (a second run or an outbox replay
 * writes nothing). Returns the row's id and whether this call wrote it.
 */
export async function insertGameBonus(
  scope: SystemScope,
  input: { membershipId: string; shopId: string; ukDay: string; gold: number },
  tx: Transaction,
): Promise<{ id: string; written: boolean }> {
  const key = `bonus_game:${input.membershipId}:${input.ukDay}`;
  return withScope(
    scope,
    async (q) => {
      const [written] = await q
        .insert(ledgerEntries)
        .values({
          membershipId: input.membershipId,
          shopId: input.shopId,
          type: "bonus_game",
          points: input.gold,
          programVersion: null,
          idempotencyKey: key,
          ref: {},
        })
        .onConflictDoNothing({ target: ledgerEntries.idempotencyKey })
        .returning({ id: ledgerEntries.id });
      if (written) return { id: written.id, written: true };
      const [existing] = await q
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.idempotencyKey, key))
        .limit(1);
      if (!existing) throw new Error("bonus_game row neither written nor found");
      return { id: existing.id, written: false };
    },
    tx,
  );
}

/** The engine's new member state after a bonus (no visit: purchase count and last visit stay). */
export async function writeGameMembershipState(
  scope: SystemScope,
  membershipId: string,
  next: Omit<GameMembership, "id" | "userId" | "joinedAt" | "leftAt">,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(memberships)
        .set({
          progressGold: next.progressGold,
          ingotsCompleted: next.ingotsCompleted,
          ingotStartedAt: next.ingotStartedAt,
          milestonesReached: [...next.milestonesReached],
          goldShortfall: next.goldShortfall,
          tier: next.tier,
          streakWeeks: next.streakWeeks,
          streakLastWeekStart: next.streakLastWeekStart,
          updatedAt: sql`now()`,
        })
        .where(eq(memberships.id, membershipId)),
    tx,
  );
}

export type GameUnlockedReward = {
  kind: "main" | "milestone";
  label: string;
  ingotNumber: number;
  milestonePercent: number | null;
  rewardsVersion: number;
  isMystery: boolean;
};

/** Rewards a game bonus unlocked (no request: a bonus-only award, as a referrer's, P3-11). */
export async function insertGameRewards(
  scope: SystemScope,
  input: { membershipId: string; shopId: string; rows: readonly GameUnlockedReward[] },
  tx: Transaction,
): Promise<string[]> {
  if (input.rows.length === 0) return [];
  const out = await withScope(
    scope,
    (q) =>
      q
        .insert(rewards)
        .values(
          input.rows.map((r) => ({
            ...r,
            membershipId: input.membershipId,
            shopId: input.shopId,
            requestId: null,
          })),
        )
        .returning({ id: rewards.id }),
    tx,
  );
  return out.map((r) => r.id);
}

/** Settles a pending bonus: paid with its ledger row, or refused with a reason code. */
export async function settleGameReward(
  scope: SystemScope,
  sessionId: string,
  outcome: { paid: string } | { refused: string },
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(gameSessions)
        .set(
          "paid" in outcome
            ? { rewardStatus: "paid", rewardLedgerId: outcome.paid }
            : { rewardStatus: "refused", rewardRefusedReason: outcome.refused },
        )
        .where(and(eq(gameSessions.id, sessionId), eq(gameSessions.rewardStatus, "pending"))),
    tx,
  );
}

/** The id of the caller's own session, or null (another player's or none: RLS). */
export async function readOwnGameSessionId(
  scope: CustomerScope,
  sessionId: string,
): Promise<string | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(and(eq(gameSessions.id, sessionId), ownedBy(gameSessions.userId, scope)))
      .limit(1),
  );
  return row?.id ?? null;
}

/**
 * The caller's rank on a shop's board for a week, inside the caller's transaction: in a savepoint, so a refusal (the
 * player left the shop since the start: 42501) reads as no rank and the transaction (the score) goes on.
 */
export async function readOwnBoardRank(
  scope: CustomerScope,
  shopId: string,
  week: string,
  tx: Transaction,
): Promise<number | null> {
  return withScope(
    scope,
    async (q) => {
      try {
        return await q.transaction(async (sp) => {
          const rows = await sp.execute<{ rank: number; mine: boolean }>(
            sql`SELECT rank, mine FROM public.game_board(${shopId}::uuid, ${week}::date)`,
          );
          return [...rows].find((r) => r.mine)?.rank ?? null;
        });
      } catch (err) {
        if (pgError(err).code === PG.INSUFFICIENT_PRIVILEGE) return null;
        throw err;
      }
    },
    tx,
  );
}

/** A joined shop as the start screen reads it: the shop's reward settings and whether today's bonus there is taken. */
export type GameStartFacts = {
  shopId: string;
  enabled: boolean;
  threshold: number | null;
  bonusGold: number | null;
  earnedToday: boolean;
};

/**
 * What the start screen says before play (P4-07 plan §4): for each of the caller's current memberships, the shop's
 * reward settings (members read them, RLS) and whether today's bonus there is pending or paid; and the caller's
 * rewarded plays today (UK day, the database's clock). Customer scope: own rows only.
 */
export async function readOwnGameStart(
  scope: CustomerScope,
  tx?: Transaction,
): Promise<{ eligibleToday: number; shops: GameStartFacts[] }> {
  return withScope(
    scope,
    async (q) => {
      const shopsRows = await q.execute<GameStartFacts>(sql`
      SELECT m.shop_id AS "shopId", coalesce(g.enabled, false) AS enabled, g.threshold,
             g.bonus_gold AS "bonusGold",
             EXISTS (SELECT 1 FROM game_sessions s
                      WHERE s.user_id = ${scope.userId}::uuid AND s.membership_id = m.id
                        AND s.uk_day = ${LONDON_TODAY}
                        AND s.reward_status IN ('pending', 'paid')) AS "earnedToday"
        FROM memberships m
        LEFT JOIN game_reward_settings g ON g.shop_id = m.shop_id
       WHERE m.user_id = ${scope.userId}::uuid AND m.left_at IS NULL`);
      const day = await q.execute<{ eligibleToday: number }>(sql`
      SELECT count(*)::int AS "eligibleToday" FROM game_sessions s
       WHERE s.user_id = ${scope.userId}::uuid AND s.uk_day = ${LONDON_TODAY} AND s.eligible`);
      return { eligibleToday: [...day][0]?.eligibleToday ?? 0, shops: [...shopsRows] };
    },
    tx,
  );
}

/**
 * P4-08 rule 8: the caller's own scored game's perfect-drop pattern (perfects, drop count, score, UK day), or null
 * when the session isn't the caller's or isn't scored.
 */
export async function readOwnScoredPattern(
  scope: CustomerScope,
  sessionId: string,
): Promise<{ ukDay: string; perfects: number; drops: number; score: number } | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        ukDay: gameSessions.ukDay,
        perfects: gameSessions.perfects,
        drops: sql<number | null>`cardinality(${gameSessions.drops})`,
        score: gameSessions.score,
      })
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.id, sessionId),
          eq(gameSessions.status, "scored"),
          ownedBy(gameSessions.userId, scope),
        ),
      )
      .limit(1),
  );
  if (!row || row.perfects === null || row.drops === null || row.score === null) return null;
  return { ukDay: row.ukDay, perfects: row.perfects, drops: row.drops, score: row.score };
}
