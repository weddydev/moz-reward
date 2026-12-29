import "server-only";
import {
  canonicalHappyHours,
  HAPPY_HOUR_LIMITS,
  type HappyHours,
  happyHourProblems,
  NO_HAPPY_HOURS,
  sameHappyHours,
} from "@/lib/loyalty/happy-hour";
import { describeHappyHourChange } from "@/lib/loyalty/happy-hour-edit";
import {
  describeChanges,
  mainRewardOf,
  type ProgrammeRules,
  rewardsFromFor,
  rulesOf,
  sameRules,
} from "@/lib/loyalty/programme";
import { currencyOf } from "@/lib/money";
import { displayVariant } from "@/lib/uploads";
import type { ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import {
  insertProgrammeVersion,
  listProgrammeVersions,
  lockProgrammeSaves,
} from "@/server/repos/loyalty";
import { readShopCountry } from "@/server/repos/shop-settings";
import { attachRewardImage, readUpload } from "@/server/repos/uploads";
import { assertPlanAllows } from "./plan-guard";

export const STALE_PROGRAMME =
  "The programme was changed in another tab or by another owner. Reload the page to see the latest version.";

export const REWARD_PICTURE_GONE =
  "That picture is no longer available. Please choose it again." as const;

export type SaveProgrammeResult =
  | { kind: "unchanged"; version: number }
  | {
      kind: "saved";
      version: number;
      /** When the main reward and milestones apply; later than `activeFrom` when members get notice. */
      rewardsFrom: Date;
      activeFrom: Date;
      changes: string[];
    };

/**
 * C-61: the picture for `rules`, from the owner's `reward` upload (never a key from the request). It must be this
 * shop's processed reward image, not released; its key is the variant it is shown at. A picture the programme
 * already uses keeps the same key, so an unchanged picture is no rewards change.
 */
async function withPicture(
  scope: ShopScope,
  rules: ProgrammeRules,
  uploadId: string | null,
  tx: Transaction,
): Promise<{ rules: ProgrammeRules; attach: boolean }> {
  const text = { text: rules.mainReward.text };
  if (uploadId === null) return { rules: { ...rules, mainReward: text }, attach: false };
  const row = await readUpload(scope, uploadId, tx);
  const shown = row?.variants ? displayVariant(row.variants) : null;
  if (!row || row.purpose !== "reward" || row.status !== "ready" || row.releasedAt || !shown) {
    throw new AppError("VALIDATION", REWARD_PICTURE_GONE, {
      "mainReward.image": [REWARD_PICTURE_GONE],
    });
  }
  return {
    rules: { ...rules, mainReward: mainRewardOf({ ...text, imageKey: shown.key }) },
    attach: row.attachedAt === null,
  };
}

/**
 * Saves the owner's settings as a new immutable version (P1-05, PRODUCT §6). Nothing else is written: members'
 * progress, ledger and rewards are untouched, and each member's current ingot keeps the terms it started under
 * (`ingotTerms`). `baseVersion` is the version the form was opened on; any other latest version means the form
 * is stale and nothing is saved. Saving identical rules creates no version. `now` is injectable for tests.
 *
 * The 14-day notice to members (PRODUCT §6, C-58): when the main reward or milestones change (`rewardsFrom` is
 * later than `activeFrom`), a `loyalty-change-notice` job is written in this same transaction; its handler gives
 * every current member one in-app notice (src/server/notifications/loyalty-notice.ts). A rolled-back save
 * writes nothing.
 *
 * The main reward's picture (C-61) comes from `rewardImageUploadId` (`withPicture`); a new one is attached in the
 * same transaction. Adding, changing or removing it is a rewards change, so it shows only after the notice.
 */
export async function saveProgramme(
  scope: ShopScope,
  input: { baseVersion: number; rules: ProgrammeRules; rewardImageUploadId?: string | null },
  tx: Transaction,
  now: Date = new Date(),
): Promise<SaveProgrammeResult> {
  // Defence in depth: the action's policy already requires the owner role, and RLS refuses staff inserts.
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  await assertPlanAllows(scope, tx, "dashboard-edit", now); // P2-10: read-only while restricted
  await lockProgrammeSaves(scope, tx);
  const versions = await listProgrammeVersions(scope, tx);
  const latest = versions.at(-1) ?? null;
  if ((latest?.version ?? 0) !== input.baseVersion) throw new AppError("CONFLICT", STALE_PROGRAMME);
  const uploadId = input.rewardImageUploadId ?? null;
  const { rules, attach } = await withPicture(scope, input.rules, uploadId, tx);
  if (latest && sameRules(latest, rules)) return { kind: "unchanged", version: latest.version };
  // A new picture is attached in this transaction (the sweep then keeps it for good); too old to attach → gone.
  if (attach && uploadId && !(await attachRewardImage(scope, uploadId, tx))) {
    throw new AppError("VALIDATION", REWARD_PICTURE_GONE, {
      "mainReward.image": [REWARD_PICTURE_GONE],
    });
  }

  // Versions are ordered in time too: a host whose clock lags never dates a version before the previous one.
  const activeFrom =
    latest && latest.activeFrom.getTime() > now.getTime() ? latest.activeFrom : now;
  const rewardsFrom = rewardsFromFor(versions, rules, activeFrom);
  const saved = await insertProgrammeVersion(scope, tx, {
    version: (latest?.version ?? 0) + 1,
    rules,
    // P3-09: the happy hour is saved on its own (`saveHappyHours`); a programme save keeps the latest windows.
    happyHours: latest?.happyHours ?? NO_HAPPY_HOURS,
    rewardUploadId: uploadId,
    activeFrom,
    rewardsFrom,
  });
  if (saved.rewardsFrom.getTime() > saved.activeFrom.getTime()) {
    await writeOutbox(scope, tx, "notifications", "loyalty-change-notice", {
      shopId: scope.shopId,
      version: saved.version,
      savedAt: now.toISOString(),
    });
  }
  return {
    kind: "saved",
    version: saved.version,
    activeFrom: saved.activeFrom,
    rewardsFrom: saved.rewardsFrom,
    changes: describeChanges(latest, rules, currencyOf(await readShopCountry(scope, tx))),
  };
}

export const HAPPY_HOUR_NEEDS_PROGRAMME =
  "Set up your loyalty programme first, then add happy hours." as const;

export const HAPPY_HOUR_WRONG_CLOCK =
  "These hours are on another country's clock. Reload the page and try again." as const;

export type SaveHappyHoursResult =
  | { kind: "unchanged"; version: number }
  | { kind: "saved"; version: number; activeFrom: Date; change: string };

/**
 * Saves the shop's happy hours (P3-09, PRODUCT §10) as a new programme version: the latest version's rules (and its
 * reward picture) with the new windows, in force from now. Owner only, read-only while restricted (P2-10), stale
 * forms refused as for `saveProgramme`, identical windows create no version. Windows are checked here (bad times,
 * end not after start, overlaps on a day, 3 a day); the CHECK of migration 0106 is the second wall on the shape.
 * The clock (IC-3) is the shop's own country's, read from its row, or none (London: what an old page showed its owner),
 * which hours that already carry a clock refuse.
 * A request keeps the multiplier in force at its `requestedAt`, so a pause or an edit never changes one already made.
 */
export async function saveHappyHours(
  scope: ShopScope,
  input: { baseVersion: number; happyHours: HappyHours },
  tx: Transaction,
  now: Date = new Date(),
): Promise<SaveHappyHoursResult> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  await assertPlanAllows(scope, tx, "dashboard-edit", now);
  const next = canonicalHappyHours(input.happyHours);
  if (next.windows.length > HAPPY_HOUR_LIMITS.total) throw new AppError("VALIDATION");
  const problems = happyHourProblems(next.windows);
  if (problems.length > 0) {
    // Field keys follow the canonical order, which is the order the editor shows after a save.
    const fields: Record<string, string[]> = {};
    for (const p of problems)
      (fields[`windows.${String(p.index)}.${p.field}`] ??= []).push(p.message);
    throw new AppError("VALIDATION", problems[0]?.message, fields);
  }
  if (next.clock && next.clock !== (await readShopCountry(scope, tx)))
    throw new AppError("VALIDATION", HAPPY_HOUR_WRONG_CLOCK);
  await lockProgrammeSaves(scope, tx);
  const versions = await listProgrammeVersions(scope, tx);
  const latest = versions.at(-1) ?? null;
  if (!latest) throw new AppError("CONFLICT", HAPPY_HOUR_NEEDS_PROGRAMME);
  if (latest.version !== input.baseVersion) throw new AppError("CONFLICT", STALE_PROGRAMME);
  const prev = latest.happyHours ?? NO_HAPPY_HOURS;
  // The same digits without the clock would run on London time, hours off.
  if (prev.clock && !next.clock) throw new AppError("VALIDATION", HAPPY_HOUR_WRONG_CLOCK);
  if (sameHappyHours(prev, next)) return { kind: "unchanged", version: latest.version };

  const rules = rulesOf(latest);
  const activeFrom = latest.activeFrom.getTime() > now.getTime() ? latest.activeFrom : now;
  const saved = await insertProgrammeVersion(scope, tx, {
    version: latest.version + 1,
    rules,
    happyHours: next,
    rewardUploadId: latest.mainRewardUploadId ?? null,
    activeFrom,
    // Rewards are the latest version's: in force now, or the pending change's own date (no new notice).
    rewardsFrom: rewardsFromFor(versions, rules, activeFrom),
  });
  return {
    kind: "saved",
    version: saved.version,
    activeFrom: saved.activeFrom,
    change: describeHappyHourChange(prev, next) ?? "Happy hour changed",
  };
}
