import "server-only";
import {
  describeChanges,
  mainRewardOf,
  type ProgrammeRules,
  rewardsFromFor,
  sameRules,
} from "@/lib/loyalty/programme";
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
    changes: describeChanges(latest, rules),
  };
}
