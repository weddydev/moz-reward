/**
 * P4-07 Stack the Gold rewards and leaderboards (PRODUCT §12; plan docs/plans/p4-07.md §2; rules `src/lib/game/`).
 * Migration 0121 adds the walls this file can't express: the session guard (membership, eligibility and the reward
 * snapshot derived by the database, MUST 1; no rewarded play at one's own shop, MUST 3), column grants (MUST 2), RLS,
 * the definers (`game_session_begin` and `game_profiles_raise_best`, owner `moz_game`; `game_board`, owner
 * `moz_game_board`), the board's name rule (`game_board_name`, the SQL twin of `board.ts`), the erasure trigger and
 * the retention guard.
 *
 * - `game_platform_settings`: the platform's single row (P4-09 adds its editor). Every signed-in scope reads it.
 * - `game_reward_settings`: a shop's reward switch, threshold and bonus. The owner writes it; team, members and
 *   admins read it.
 * - `game_profiles`: a player's board opt-in, anonymous handle and best score (one row per account).
 * - `game_sessions`: one server-issued game: seed, UK day and week, eligibility and snapshot from its start; the one
 *   scoring transition; the reward's progress (the worker's).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { PLAY } from "@/lib/game/plausibility";
import { GAME_LIMITS, GAME_PLATFORM_DEFAULTS, GAME_REWARD_SUGGESTED } from "@/lib/game/rewards";
import {
  GAME_HANDLE,
  GAME_REJECT_REASONS,
  GAME_REWARD_STATUSES,
  GAME_SESSION_STATUSES,
} from "@/lib/game/sessions";
import { tz } from "./_columns";
import { users } from "./auth";
import { memberships, shops } from "./core";

const n = (v: number): string => String(v);
const list = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(", ");

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const gamePlatformSettings = pgTable(
  "game_platform_settings",
  {
    /** Always true: the table holds one row (the migration inserts it). */
    id: boolean().primaryKey().default(true),
    eligiblePlaysPerDay: smallint().notNull().default(GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay),
    bonusMaxGold: smallint().notNull().default(GAME_PLATFORM_DEFAULTS.bonusMaxGold),
    thresholdMin: smallint().notNull().default(GAME_PLATFORM_DEFAULTS.thresholdMin),
    thresholdMax: smallint().notNull().default(GAME_PLATFORM_DEFAULTS.thresholdMax),
    updatedAt: tz().defaultNow().notNull(),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("game_platform_settings_single", sql`${t.id}`),
    check(
      "game_platform_settings_bounds",
      sql`${t.eligiblePlaysPerDay} BETWEEN ${sql.raw(n(GAME_LIMITS.eligiblePlaysPerDay.min))} AND ${sql.raw(n(GAME_LIMITS.eligiblePlaysPerDay.max))}
          AND ${t.bonusMaxGold} BETWEEN ${sql.raw(n(GAME_LIMITS.bonusMaxGold.min))} AND ${sql.raw(n(GAME_LIMITS.bonusMaxGold.max))}
          AND ${sql.raw(n(GAME_LIMITS.threshold.min))} <= ${t.thresholdMin} AND ${t.thresholdMin} <= ${t.thresholdMax}
          AND ${t.thresholdMax} <= ${sql.raw(n(GAME_LIMITS.threshold.max))}`,
    ),
    index("game_platform_settings_updated_by_idx").on(t.updatedBy),
  ],
);

export const gameRewardSettings = pgTable(
  "game_reward_settings",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** Off by default: a shop switches rewards on from its Loyalty page. */
    enabled: boolean().notNull().default(false),
    threshold: smallint().notNull().default(GAME_REWARD_SUGGESTED.threshold),
    bonusGold: smallint().notNull().default(GAME_REWARD_SUGGESTED.bonusGold),
    updatedAt: tz().defaultNow().notNull(),
    /** Set by the database to the saving owner. */
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check(
      "game_reward_settings_bounds",
      sql`${t.threshold} BETWEEN ${sql.raw(n(GAME_LIMITS.threshold.min))} AND ${sql.raw(n(GAME_LIMITS.threshold.max))}
          AND ${t.bonusGold} BETWEEN ${sql.raw(n(GAME_LIMITS.bonusMaxGold.min))} AND ${sql.raw(n(GAME_LIMITS.bonusMaxGold.max))}`,
    ),
    index("game_reward_settings_updated_by_idx").on(t.updatedBy),
  ],
);

export const gameProfiles = pgTable(
  "game_profiles",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** "Show me on leaderboards": off by default (COMPLIANCE §7). */
    boardOptIn: boolean().notNull().default(false),
    /** When the player last switched the board on (the consent record with the audit row); null while off. */
    optedInAt: tz(),
    /** Drawn by the database once; never changes ("Stacker 4821"). */
    handle: smallint()
      .notNull()
      .default(
        sql`(${sql.raw(n(GAME_HANDLE.min))} + floor(random() * ${sql.raw(n(GAME_HANDLE.max - GAME_HANDLE.min + 1))}))::smallint`,
      ),
    /** Raised by the database beside a scored session (never lowered). */
    bestScore: integer().notNull().default(0),
    updatedAt: tz().defaultNow().notNull(),
  },
  (t) => [
    check(
      "game_profiles_handle",
      sql`${t.handle} BETWEEN ${sql.raw(n(GAME_HANDLE.min))} AND ${sql.raw(n(GAME_HANDLE.max))}`,
    ),
    check("game_profiles_best", sql`${t.bestScore} BETWEEN 0 AND ${sql.raw(n(PLAY.maxScore))}`),
    check("game_profiles_opt_in", sql`${t.boardOptIn} = (${t.optedInAt} IS NOT NULL)`),
  ],
);

export const gameSessions = pgTable(
  "game_sessions",
  {
    /** Random (v4) and set by the database: a session id is unguessable. */
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The caller's current membership of `shopId` at the start (the guard finds it); null = practice. */
    membershipId: uuid().references(() => memberships.id, { onDelete: "cascade" }),
    shopId: uuid().references(() => shops.id, { onDelete: "cascade" }),
    /** Drawn by the database (32 random bits), never chosen by the client. */
    seed: integer()
      .notNull()
      .default(sql`('x' || left(gen_random_uuid()::text, 8))::bit(32)::int`),
    startedAt: tz().notNull().defaultNow(),
    /** Europe/London date and Monday of `startedAt` (set by the guard). */
    ukDay: date().notNull(),
    weekStart: date().notNull(),
    /** A rewarded play (the guard decides), its slot of the day and the shop's threshold and bonus at the start. */
    eligible: boolean().notNull().default(false),
    eligibleSlot: smallint(),
    threshold: smallint(),
    bonusGold: smallint(),
    status: text({ enum: GAME_SESSION_STATUSES }).notNull().default("open"),
    submittedAt: tz(),
    score: integer(),
    gameMs: integer(),
    /** The `sinceSpawn` (ms) of each drop, as the client recorded it (the worker replays them before paying). */
    drops: doublePrecision().array(),
    perfects: smallint(),
    /** sha-256 of the canonical submission (an identical retry gets the stored result). */
    payloadHash: bytea(),
    rejectReason: text({ enum: GAME_REJECT_REASONS }),
    rewardStatus: text({ enum: GAME_REWARD_STATUSES }),
    /** The worker's: the `bonus_game` ledger row it wrote, or why it refused (a code). */
    rewardLedgerId: uuid(),
    rewardRefusedReason: text(),
  },
  (t) => [
    index("game_sessions_user_day_idx").on(t.userId, t.ukDay),
    uniqueIndex("game_sessions_open_uq")
      .on(t.userId)
      .where(sql`${t.status} = 'open'`),
    uniqueIndex("game_sessions_eligible_slot_uq")
      .on(t.userId, t.ukDay, t.eligibleSlot)
      .where(sql`${t.eligible}`),
    uniqueIndex("game_sessions_reward_day_uq")
      .on(t.membershipId, t.ukDay)
      .where(sql`${t.rewardStatus} IN ('pending', 'paid')`),
    index("game_sessions_membership_idx").on(t.membershipId),
    index("game_sessions_board_idx")
      .on(t.shopId, t.weekStart, t.score.desc())
      .where(sql`${t.status} = 'scored'`),
    index("game_sessions_started_idx").on(t.startedAt),
    check(
      "game_sessions_shape",
      sql`${t.status} IN (${sql.raw(list(GAME_SESSION_STATUSES))})
          AND (${t.shopId} IS NULL) = (${t.membershipId} IS NULL)
          AND (NOT ${t.eligible} OR ${t.shopId} IS NOT NULL)
          AND ${t.eligible} = (${t.eligibleSlot} IS NOT NULL)
          AND ${t.eligible} = (${t.threshold} IS NOT NULL)
          AND ${t.eligible} = (${t.bonusGold} IS NOT NULL)
          AND (${t.eligibleSlot} IS NULL OR ${t.eligibleSlot} BETWEEN 1 AND ${sql.raw(n(GAME_LIMITS.eligiblePlaysPerDay.max))})
          AND (${t.threshold} IS NULL OR ${t.threshold} BETWEEN ${sql.raw(n(GAME_LIMITS.threshold.min))} AND ${sql.raw(n(GAME_LIMITS.threshold.max))})
          AND (${t.bonusGold} IS NULL OR ${t.bonusGold} BETWEEN ${sql.raw(n(GAME_LIMITS.bonusMaxGold.min))} AND ${sql.raw(n(GAME_LIMITS.bonusMaxGold.max))})
          AND (${t.status} IN ('scored', 'rejected', 'voided')) = (${t.submittedAt} IS NOT NULL)
          AND (${t.status} = 'rejected') = (${t.rejectReason} IS NOT NULL)
          AND (${t.rejectReason} IS NULL OR ${t.rejectReason} IN (${sql.raw(list(GAME_REJECT_REASONS))}))
          AND (${t.status} NOT IN ('scored', 'voided') OR (${t.score} IS NOT NULL AND ${t.gameMs} IS NOT NULL
               AND ${t.drops} IS NOT NULL AND ${t.perfects} IS NOT NULL AND ${t.payloadHash} IS NOT NULL))
          AND (${t.status} IN ('scored', 'rejected', 'voided') OR (${t.score} IS NULL AND ${t.gameMs} IS NULL
               AND ${t.drops} IS NULL AND ${t.perfects} IS NULL AND ${t.payloadHash} IS NULL))`,
    ),
    check(
      "game_sessions_result",
      sql`(${t.score} IS NULL OR ${t.score} BETWEEN 0 AND ${sql.raw(n(PLAY.maxScore))})
          AND (${t.gameMs} IS NULL OR ${t.gameMs} >= 0)
          AND (${t.perfects} IS NULL OR ${t.perfects} >= 0)
          AND (${t.drops} IS NULL OR cardinality(${t.drops}) BETWEEN 1 AND ${sql.raw(n(PLAY.maxDrops))})
          AND (${t.payloadHash} IS NULL OR octet_length(${t.payloadHash}) = 32)`,
    ),
    check(
      "game_sessions_reward",
      sql`(${t.rewardStatus} IS NULL OR (${t.rewardStatus} IN (${sql.raw(list(GAME_REWARD_STATUSES))})
               AND ${t.status} IN ('scored', 'voided') AND ${t.eligible} AND ${t.score} >= ${t.threshold}))
          AND (coalesce(${t.rewardStatus}, '') = 'paid') = (${t.rewardLedgerId} IS NOT NULL)
          AND (coalesce(${t.rewardStatus}, '') = 'refused') = (${t.rewardRefusedReason} IS NOT NULL)
          AND (${t.rewardRefusedReason} IS NULL OR ${t.rewardRefusedReason} ~ '^[a-z_]{1,40}$')`,
    ),
  ],
);
