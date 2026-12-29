/**
 * P1-05 loyalty programmes (ARCHITECTURE §4, PRODUCT §6). One row per version, never updated (trigger 0024);
 * a save appends `version + 1`. `active_from` is when the earn rules and the ingot size of new ingots apply;
 * `rewards_from` is when the main reward and milestones apply (14 days' notice for a change). Resolution rules:
 * `src/lib/loyalty/programme.ts`. The jsonb shapes are the `ProgrammeRules` fields, validated on the way in by
 * `src/features/loyalty/programme-input.ts`; the CHECKs are the database's second wall on the numbers.
 */
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { StoredHappyHours } from "@/lib/loyalty/happy-hour";
import type { MilestoneRule } from "@/lib/loyalty/programme";
import { id, timestamps, tz } from "./_columns";
import { shops, uploads } from "./core";

export const loyaltyEarnMode = pgEnum("loyalty_earn_mode", ["per_visit", "per_pound"]);

export const loyaltyPrograms = pgTable(
  "loyalty_programs",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    earnMode: loyaltyEarnMode().notNull(),
    earnRate: integer().notNull(),
    ingotSize: integer().notNull(),
    /**
     * `{ text, imageKey? }`: `imageKey` (C-61, P2-05) is the storage key of the reward picture's WebP, one of the
     * variants of `main_reward_upload_id` (the 0047 guard checks both on insert; they are set or unset together).
     */
    mainReward: jsonb().$type<{ text: string; imageKey?: string }>().notNull(),
    /** C-61: the shop's `reward` upload the picture came from (attached by the save, never released). */
    mainRewardUploadId: uuid(),
    milestones: jsonb().$type<MilestoneRule[]>().notNull(),
    streak: jsonb().$type<{ bonusGold: number }>(),
    tiers: jsonb().$type<{ silver: number; gold: number }>().notNull(),
    expiryMonths: smallint(),
    /** Days a reward stays redeemable after unlock (P1-16): 90 unless the shop sets longer, at most 365. */
    rewardValidDays: smallint().notNull().default(90),
    /**
     * P3-09 happy hour (`src/lib/loyalty/happy-hour.ts`): `{ paused, notify, windows: [{ day, start, end, percent }] }`,
     * in force with this version's earn rules. Validated by the save service (overlaps, limits); the CHECK is the
     * second wall on the shape (migration 0106).
     */
    happyHours: jsonb()
      .$type<StoredHappyHours>()
      .notNull()
      .default(sql`'{"paused": false, "notify": false, "windows": []}'::jsonb`),
    activeFrom: tz().notNull(),
    rewardsFrom: tz().notNull(),
    /**
     * The owner who saved it. No FK, like audit_logs: versions are never updated, so an erased account can't be
     * nulled out here, and the id alone is pseudonymous once the account row is gone.
     */
    createdBy: uuid().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("loyalty_programs_shop_version_uq").on(t.shopId, t.version),
    check("loyalty_programs_version_positive", sql`${t.version} >= 1`),
    check(
      "loyalty_programs_earn_rate_range",
      sql`(${t.earnMode} = 'per_visit' AND ${t.earnRate} BETWEEN 1 AND 500) OR (${t.earnMode} = 'per_pound' AND ${t.earnRate} BETWEEN 1 AND 100)`,
    ),
    check("loyalty_programs_ingot_size_range", sql`${t.ingotSize} BETWEEN 100 AND 100000`),
    check(
      "loyalty_programs_main_reward_shape",
      sql`jsonb_typeof(${t.mainReward}) = 'object' AND jsonb_typeof(${t.mainReward}->'text') = 'string'`,
    ),
    check(
      "loyalty_programs_milestones_shape",
      sql`jsonb_typeof(${t.milestones}) = 'array' AND jsonb_array_length(${t.milestones}) <= 3`,
    ),
    check(
      "loyalty_programs_streak_shape",
      sql`${t.streak} IS NULL OR (jsonb_typeof(${t.streak}->'bonusGold') = 'number' AND (${t.streak}->>'bonusGold')::numeric BETWEEN 1 AND 500)`,
    ),
    check(
      "loyalty_programs_tiers_shape",
      sql`jsonb_typeof(${t.tiers}->'silver') = 'number' AND jsonb_typeof(${t.tiers}->'gold') = 'number' AND (${t.tiers}->>'silver')::numeric >= 1 AND (${t.tiers}->>'gold')::numeric > (${t.tiers}->>'silver')::numeric AND (${t.tiers}->>'gold')::numeric <= 1000`,
    ),
    check(
      "loyalty_programs_expiry_range",
      sql`${t.expiryMonths} IS NULL OR ${t.expiryMonths} BETWEEN 12 AND 60`,
    ),
    check("loyalty_programs_reward_valid_days_range", sql`${t.rewardValidDays} BETWEEN 90 AND 365`),
    check(
      "loyalty_programs_happy_hours_shape",
      // Every term is non-null (a NULL CHECK passes, as 0047's): a missing key reads as '' or 99.
      sql`jsonb_typeof(${t.happyHours}) = 'object' AND COALESCE(jsonb_typeof(${t.happyHours}->'paused'), '') = 'boolean' AND COALESCE(jsonb_typeof(${t.happyHours}->'notify'), '') = 'boolean' AND COALESCE(jsonb_typeof(${t.happyHours}->'windows'), '') = 'array' AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(${t.happyHours}->'windows') = 'array' THEN ${t.happyHours}->'windows' END), 99) <= 21 AND NOT jsonb_path_exists(${t.happyHours}, '$.windows[*] ? (!exists(@.day) || !exists(@.start) || !exists(@.end) || !exists(@.percent) || @.day.type() != "number" || @.start.type() != "string" || @.end.type() != "string" || @.percent.type() != "number" || !(@.day == 1 || @.day == 2 || @.day == 3 || @.day == 4 || @.day == 5 || @.day == 6 || @.day == 7) || !(@.percent == 150 || @.percent == 200 || @.percent == 300) || !(@.start like_regex "^([01][0-9]|2[0-3]):[0-5][0-9]$") || !(@.end like_regex "^([01][0-9]|2[0-3]):[0-5][0-9]$") || @.end <= @.start)')`,
    ),
    check("loyalty_programs_rewards_after_active", sql`${t.rewardsFrom} >= ${t.activeFrom}`),
    check(
      "loyalty_programs_reward_image_pair",
      // Every term is non-null (a NULL CHECK passes): `?` first, so jsonb_typeof never sees a missing key.
      sql`(${t.mainRewardUploadId} IS NULL AND NOT (${t.mainReward} ? 'imageKey')) OR (${t.mainRewardUploadId} IS NOT NULL AND (${t.mainReward} ? 'imageKey') AND jsonb_typeof(${t.mainReward}->'imageKey') = 'string')`,
    ),
    foreignKey({
      name: "loyalty_programs_reward_upload_fk",
      columns: [t.mainRewardUploadId, t.shopId],
      foreignColumns: [uploads.id, uploads.shopId],
    }),
  ],
);
