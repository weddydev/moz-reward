import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { NO_HAPPY_HOURS } from "@/lib/loyalty/happy-hour";
import {
  ingotTerms,
  type ProgrammeRules,
  rewardsVersionAt,
  TEMPLATES,
} from "@/lib/loyalty/programme";
import type { UploadPurpose, UploadVariant } from "@/lib/uploads";
import { mintShopScope, systemScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { loyaltyPrograms, uploads } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { insertProgrammeVersion, listProgrammeVersions } from "@/server/repos/loyalty";
import { attachRewardImage, discardableUploads } from "@/server/repos/uploads";
import { REWARD_PICTURE_GONE, saveProgramme } from "@/server/services/loyalty-programme";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * C-61 (P2-05, from P1-05): the loyalty main reward's optional picture. It comes only from this shop's processed
 * `reward` upload (never a key from the request), is attached by the programme save in its own transaction, and
 * adding, changing or removing it is a rewards change (14 days' notice). The database refuses a version whose
 * picture isn't an attached reward image of the same shop, or whose key isn't one of that image's variants.
 */
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const BASE: ProgrammeRules = TEMPLATES.cafe.rules;

async function shopWithOwner() {
  const shop = await makeShop({ status: "active" });
  const user = await makeUser();
  await makeStaff(shop.id, user.id, "owner");
  return { shop, owner: mintShopScope({ userId: user.id, shopId: shop.id, role: "owner" }) };
}

const variantsFor = (id: string, shopId: string): UploadVariant[] =>
  [512, 1024].flatMap((w) =>
    (["avif", "webp"] as const).map((format) => ({
      format,
      width: w,
      height: w,
      key: `public/${shopId}/${id}/h${String(w)}-${String(w)}.${format}`,
    })),
  );

/** A processed upload as the image job leaves it (`ready`), written past the guards. */
async function readyUpload(
  scope: ShopScope,
  opts: { purpose?: UploadPurpose; processedAgoMs?: number; status?: "ready" | "submitted" } = {},
): Promise<{ id: string; displayKey: string }> {
  const id = newId();
  const status = opts.status ?? "ready";
  const at = new Date(Date.now() - (opts.processedAgoMs ?? 60_000));
  const variants = variantsFor(id, scope.shopId);
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: scope.shopId,
      requestedBy: scope.userId,
      purpose: opts.purpose ?? "reward",
      contentType: "image/jpeg",
      size: 1_000,
      status,
      expiresAt: new Date(at.getTime() - 60_000),
      etag: '"e"',
      submittedAt: at,
      processedAt: status === "ready" ? at : null,
      variants: status === "ready" ? variants : null,
    });
  const shown = variants.find((v) => v.format === "webp" && v.width === 1024);
  if (!shown) throw new Error("no display variant");
  return { id, displayKey: shown.key };
}

const save = (
  scope: ShopScope,
  baseVersion: number,
  rules: ProgrammeRules,
  rewardImageUploadId: string | null,
  now = new Date(),
) =>
  transaction(scope, (tx) =>
    saveProgramme(scope, { baseVersion, rules, rewardImageUploadId }, tx, now),
  );

const uploadRow = async (id: string) => {
  const [row] = await db().select().from(uploads).where(eq(uploads.id, id));
  return row;
};

async function refusal(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return `${err.code}: ${err.message}`;
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

describe("[P2-05] C-61 the main reward's picture through the upload pipeline", () => {
  it("[P2-05] a first programme with a picture: the version names the upload and its WebP, the upload is attached", async () => {
    const { owner } = await shopWithOwner();
    const pic = await readyUpload(owner);
    const now = new Date();
    const saved = await save(owner, 0, BASE, pic.id, now);
    expect(saved).toMatchObject({ kind: "saved", version: 1 });
    if (saved.kind === "saved") expect(saved.rewardsFrom).toEqual(saved.activeFrom);
    const [v1] = await listProgrammeVersions(owner);
    expect(v1?.mainReward).toEqual({ text: BASE.mainReward.text, imageKey: pic.displayKey });
    expect(v1?.mainRewardUploadId).toBe(pic.id);
    const row = await uploadRow(pic.id);
    expect(row?.attachedAt).not.toBeNull();
    expect(row?.releasedAt).toBeNull();
  });

  it("[P2-05] adding a picture later is a rewards change: members see it only after 14 days", async () => {
    const { owner } = await shopWithOwner();
    const t0 = new Date();
    await save(owner, 0, BASE, null, t0);
    const pic = await readyUpload(owner);
    const saved = await save(owner, 1, BASE, pic.id, t0);
    expect(saved).toMatchObject({ kind: "saved", version: 2 });
    if (saved.kind !== "saved") throw new Error("not saved");
    expect(saved.rewardsFrom.getTime() - saved.activeFrom.getTime()).toBe(14 * DAY);
    expect(saved.changes).toEqual(["Main reward picture added"]);
    const versions = await listProgrammeVersions(owner);
    expect(rewardsVersionAt(versions, t0)?.mainReward.imageKey).toBeUndefined();
    const later = new Date(t0.getTime() + 14 * DAY);
    expect(rewardsVersionAt(versions, later)?.mainReward.imageKey).toBe(pic.displayKey);
    expect(ingotTerms(versions, later)?.mainReward).toEqual({
      text: BASE.mainReward.text,
      imageKey: pic.displayKey,
    });
  });

  it("[P2-05] the same picture again is no change; removing or replacing it is (and keeps old versions' images)", async () => {
    const { owner } = await shopWithOwner();
    const first = await readyUpload(owner);
    await save(owner, 0, BASE, first.id);
    expect(await save(owner, 1, BASE, first.id)).toEqual({ kind: "unchanged", version: 1 });

    const second = await readyUpload(owner);
    const replaced = await save(owner, 1, BASE, second.id);
    expect(replaced).toMatchObject({ kind: "saved", changes: ["Main reward picture changed"] });
    const removed = await save(owner, 2, BASE, null);
    expect(removed).toMatchObject({ kind: "saved", changes: ["Main reward picture removed"] });

    const versions = await listProgrammeVersions(owner);
    expect(versions.map((v) => v.mainRewardUploadId)).toEqual([first.id, second.id, null]);
    expect(versions[2]?.mainReward).toEqual({ text: BASE.mainReward.text });
    // Both images stay attached and unreleased: older versions still show them; the sweep never takes them.
    for (const id of [first.id, second.id]) {
      const row = await uploadRow(id);
      expect(row?.attachedAt).not.toBeNull();
      expect(row?.releasedAt).toBeNull();
    }
    const far = new Date(Date.now() + 400 * DAY);
    const sweepable = await discardableUploads(
      systemScope("test: sweep"),
      { releasedBefore: far, unusedBefore: far, retentionBefore: far },
      1_000,
    );
    expect(sweepable.map((r) => r.id)).not.toContain(first.id);
    expect(sweepable.map((r) => r.id)).not.toContain(second.id);
  });

  it("[P2-05] another shop's image, a logo, an unprocessed or unknown upload is refused and nothing is saved", async () => {
    const { owner } = await shopWithOwner();
    const other = await shopWithOwner();
    const cases = [
      (await readyUpload(other.owner)).id,
      (await readyUpload(owner, { purpose: "logo" })).id,
      (await readyUpload(owner, { purpose: "receipt" })).id,
      (await readyUpload(owner, { status: "submitted" })).id,
      newId(),
    ];
    for (const id of cases) {
      expect(await refusal(() => save(owner, 0, BASE, id))).toBe(
        `VALIDATION: ${REWARD_PICTURE_GONE}`,
      );
    }
    expect(await listProgrammeVersions(owner)).toEqual([]);
    expect((await uploadRow(cases[0] ?? ""))?.attachedAt).toBeNull();
  });

  it("[P2-05] a never-saved picture older than 20 h is refused (the sweep may be deleting its files)", async () => {
    const { owner } = await shopWithOwner();
    const stale = await readyUpload(owner, { processedAgoMs: 21 * HOUR });
    expect(await refusal(() => save(owner, 0, BASE, stale.id))).toBe(
      `VALIDATION: ${REWARD_PICTURE_GONE}`,
    );
    expect(await listProgrammeVersions(owner)).toEqual([]);
    expect((await uploadRow(stale.id))?.attachedAt).toBeNull();
    // An image already in the programme stays usable however old it is.
    const kept = await readyUpload(owner, { processedAgoMs: 19 * HOUR });
    await save(owner, 0, BASE, kept.id);
    await db()
      .update(uploads)
      .set({ processedAt: new Date(Date.now() - 30 * DAY) })
      .where(eq(uploads.id, kept.id));
    const edited = await save(owner, 1, { ...BASE, earnRate: 150 }, kept.id);
    expect(edited).toMatchObject({ kind: "saved", version: 2 });
  });
});

describe("[P2-05] C-61 database walls (past the app)", () => {
  const insert = (scope: ShopScope, rules: ProgrammeRules, rewardUploadId: string | null) =>
    transaction(scope, async (tx) => {
      const at = new Date();
      return insertProgrammeVersion(scope, tx, {
        happyHours: NO_HAPPY_HOURS,
        version: 1,
        rules,
        rewardUploadId,
        activeFrom: at,
        rewardsFrom: at,
      });
    });
  const withKey = (imageKey: string): ProgrammeRules => ({
    ...BASE,
    mainReward: { text: BASE.mainReward.text, imageKey },
  });

  it("[P2-05] a key that isn't the upload's own variant, or an unattached upload, is refused (42501)", async () => {
    const { owner } = await shopWithOwner();
    const pic = await readyUpload(owner);
    // Not attached yet.
    expect(await refusal(() => insert(owner, withKey(pic.displayKey), pic.id))).toBe("42501");
    await transaction(owner, (tx) => attachRewardImage(owner, pic.id, tx));
    // A free-form key, e.g. another shop's image or a receipt photo's private key.
    expect(
      await refusal(() =>
        insert(owner, withKey(`public/${owner.shopId}/someone-else/y.webp`), pic.id),
      ),
    ).toBe("42501");
    // The real variant goes in.
    await insert(owner, withKey(pic.displayKey), pic.id);
  });

  it("[P2-05] a picture key without its upload, or an upload without a key, breaks the pair check (23514)", async () => {
    const { owner } = await shopWithOwner();
    const pic = await readyUpload(owner);
    await transaction(owner, (tx) => attachRewardImage(owner, pic.id, tx));
    expect(await refusal(() => insert(owner, withKey(pic.displayKey), null))).toBe("23514");
    // Through the app the guard refuses first (42501); past it (owner role, no guard) the CHECK still holds.
    expect(await refusal(() => insert(owner, BASE, pic.id))).toBe("42501");
    const raw = (mainReward: ProgrammeRules["mainReward"], id: string | null) =>
      db()
        .insert(loyaltyPrograms)
        .values({
          ...BASE,
          shopId: owner.shopId,
          version: 1,
          mainReward,
          mainRewardUploadId: id,
          activeFrom: new Date(),
          rewardsFrom: new Date(),
          createdBy: owner.userId,
        });
    expect(await refusal(() => raw({ text: "Free coffee" }, pic.id))).toBe("23514");
    expect(await refusal(() => raw({ text: "Free coffee", imageKey: pic.displayKey }, null))).toBe(
      "23514",
    );
  });

  it("[P2-05] another shop's reward image can't be named, even attached (composite key 23503 / guard)", async () => {
    const { owner } = await shopWithOwner();
    const other = await shopWithOwner();
    const theirs = await readyUpload(other.owner);
    await transaction(other.owner, (tx) => attachRewardImage(other.owner, theirs.id, tx));
    const code = await refusal(() => insert(owner, withKey(theirs.displayKey), theirs.id));
    expect(["42501", "23503"]).toContain(code);
    const rows = await db()
      .select()
      .from(loyaltyPrograms)
      .where(eq(loyaltyPrograms.shopId, owner.shopId));
    expect(rows).toEqual([]);
  });

  it("[P2-05] the web may attach only a fresh, ready reward image of its own shop, once", async () => {
    const { owner } = await shopWithOwner();
    const other = await shopWithOwner();
    const fresh = await readyUpload(owner);
    const old = await readyUpload(owner, { processedAgoMs: 21 * HOUR });
    const logo = await readyUpload(owner, { purpose: "logo" });
    const theirs = await readyUpload(other.owner);
    const attach = (id: string) => transaction(owner, (tx) => attachRewardImage(owner, id, tx));
    expect(await attach(fresh.id)).toBe(true);
    expect(await attach(fresh.id)).toBe(false);
    expect(await attach(old.id)).toBe(false);
    expect(await attach(logo.id)).toBe(false);
    expect(await attach(theirs.id)).toBe(false);
    // Past the repo's filter, the uploads guard refuses the same (old image: 42501).
    const raw = await refusal(() =>
      transaction(owner, async (tx) => {
        await tx.execute(sql`UPDATE uploads SET attached_at = now() WHERE id = ${old.id}`);
      }),
    );
    expect(raw).toBe("42501");
  });
});
