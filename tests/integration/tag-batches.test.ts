import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CODE_ALPHABET } from "@/lib/codes";
import { newId } from "@/lib/id";
import { isTagPublicId, newTagPublicId, tagUrl } from "@/lib/nfc-tag";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope, mintShopScope, publicScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { adminTasks, auditLogs, nfcTagBatches, nfcTags, outbox } from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { privateStorage, tagSheetKey } from "@/server/integrations/storage";
import { renderTagBatchJob } from "@/server/jobs/tag-batch-job";
import { PER_PAGE, sheetCell, CELL, QR_PT } from "@/server/jobs/tag-sheet-pdf";
import type * as SentryModule from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";
import { readShopTags, resolveTagShopCode } from "@/server/repos/nfc-tags";
import { insertBatch } from "@/server/repos/tag-batches";
import { requestTagReplacement } from "@/server/services/shop-kit";
import {
  cancelReplacement,
  completeReplacement,
  createTagBatch,
  downloadTagSheet,
  markTagBatch,
  readQrNfcPage,
  sendReplacement,
} from "@/server/services/tag-batches";
import { makeAdmin, makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { makeNfcTag } from "@/server/testing/kit";
import { crop, decodeQr, renderPdfPage } from "../support/pdf-render";
import { ensureBucket } from "../support/storage";

/** The job's "skipped" warning to Sentry (P2-16), recorded instead of sent. */
const skipped = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/server/observability/sentry", async (importOriginal) => {
  const real = await importOriginal<typeof SentryModule>();
  return {
    ...real,
    captureJobSkipped: (...args: unknown[]) => {
      skipped.calls.push(args);
    },
  };
});

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P2-14 admin QR & NFC batches (docs/phases/P2-14-plan.md) against the real database and roles: tag IDs and the
 * public tag URL resolver (step A); batches, the job and the sheet (step B); replacement requests, C-129 (step C).
 */

beforeAll(async () => {
  await ensureBucket();
});

async function appCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

async function admin(role: "owner" | "support" | "moderator" | "finance"): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

const IP = "203.0.113.9";

const auditsFor = (entityId: string) =>
  db()
    .select({ action: auditLogs.action, actorId: auditLogs.actorId, meta: auditLogs.meta })
    .from(auditLogs)
    .where(eq(auditLogs.entityId, entityId));

const batchTags = (batchId: string) =>
  db()
    .select({
      id: nfcTags.id,
      shopId: nfcTags.shopId,
      status: nfcTags.status,
      publicId: nfcTags.publicId,
    })
    .from(nfcTags)
    .where(eq(nfcTags.batchId, batchId));

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

const VISITOR = publicScope("test: a visitor opens an NFC tag URL");

describe("[P2-14] tag IDs and the tag URL", () => {
  it("every tag gets its own well-formed public ID (the column default for rows made in SQL)", async () => {
    const shop = await makeShop();
    const a = await makeNfcTag(shop.id);
    const b = await makeNfcTag(shop.id);
    expect(isTagPublicId(a.publicId)).toBe(true);
    expect(isTagPublicId(b.publicId)).toBe(true);
    expect(a.publicId).not.toBe(b.publicId);
  });

  it("public IDs are unique and must be 20 lower-case hex characters", async () => {
    const shop = await makeShop();
    const a = await makeNfcTag(shop.id);
    expect(
      await pgCode(() => db().insert(nfcTags).values({ shopId: shop.id, publicId: a.publicId })),
    ).toBe("23505");
    expect(
      await pgCode(() =>
        db().insert(nfcTags).values({ shopId: shop.id, publicId: "0123456789ABCDEF0123" }),
      ),
    ).toBe("23514");
  });

  it("resolves a tag ID to its shop's code; unknown, malformed and not-yet-activated shops resolve to nothing", async () => {
    const shop = await makeShop();
    const tag = await makeNfcTag(shop.id);
    expect(await resolveTagShopCode(VISITOR, tag.publicId)).toBe(shop.shopCode);
    expect(await resolveTagShopCode(VISITOR, "0".repeat(20))).toBeNull();
    expect(await resolveTagShopCode(VISITOR, "not-a-tag-id' OR 1=1 --")).toBeNull();
    const pending = await makeShop({ status: "pending" });
    const early = await makeNfcTag(pending.id);
    expect(await resolveTagShopCode(VISITOR, early.publicId)).toBeNull();
  });

  it("suspended and closed shops still resolve (their landing page shows the notice)", async () => {
    for (const status of ["suspended", "closed"] as const) {
      const shop = await makeShop({ status });
      const tag = await makeNfcTag(shop.id);
      expect(await resolveTagShopCode(VISITOR, tag.publicId)).toBe(shop.shopCode);
    }
  });

  it("a replaced tag, and one replaced twice over, still lands on the same shop", async () => {
    const shop = await makeShop();
    const first = await makeNfcTag(shop.id);
    const second = await makeNfcTag(shop.id);
    const third = await makeNfcTag(shop.id);
    await db().transaction(async (tx) => {
      await tx
        .update(nfcTags)
        .set({ status: "replaced", replacedBy: second.id })
        .where(eq(nfcTags.id, first.id));
    });
    await db().transaction(async (tx) => {
      await tx
        .update(nfcTags)
        .set({ replacedBy: third.id })
        .where(eq(nfcTags.replacedBy, second.id));
      await tx
        .update(nfcTags)
        .set({ status: "replaced", replacedBy: third.id })
        .where(eq(nfcTags.id, second.id));
    });
    for (const t of [first, second, third])
      expect(await resolveTagShopCode(VISITOR, t.publicId)).toBe(shop.shopCode);
  });

  it("a tag's shop, public ID and batch never change (nfc_tags_fixed)", async () => {
    const [a, b] = [await makeShop(), await makeShop()];
    const tag = await makeNfcTag(a.id);
    expect(
      await pgCode(() => db().update(nfcTags).set({ shopId: b.id }).where(eq(nfcTags.id, tag.id))),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        db()
          .update(nfcTags)
          .set({ publicId: "f".repeat(20) })
          .where(eq(nfcTags.id, tag.id)),
      ),
    ).toBe("42501");
  });

  it("the shop's kit lists only tags in service: spares (generated/shipped) and replaced tags are left out", async () => {
    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const live = await makeNfcTag(shop.id);
    const spare = await makeNfcTag(shop.id);
    const posted = await makeNfcTag(shop.id);
    await db().update(nfcTags).set({ status: "generated" }).where(eq(nfcTags.id, spare.id));
    await db().update(nfcTags).set({ status: "shipped" }).where(eq(nfcTags.id, posted.id));
    const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const tags = await readShopTags(scope);
    expect(tags.map((t) => t.id)).toEqual([live.id]);
    expect(tags[0]?.publicId).toBe(live.publicId);
  });
});

describe("[P2-14] new batch: validation", () => {
  it("refuses malformed, duplicate, unknown, closed and not-yet-activated shops, an empty list and > 500 tags, writing nothing", async () => {
    const support = await admin("support");
    const [live, closed, pending] = [
      await makeShop(),
      await makeShop({ status: "closed" }),
      await makeShop({ status: "pending" }),
    ];
    const before = (
      await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(nfcTagBatches)
    )[0]?.n;
    const cases: [string, number, RegExp][] = [
      ["nope 12", 1, /aren't shop codes: nope, 12/],
      [`${live.shopCode} ${live.shopCode.toLowerCase()}`, 1, /more than once/],
      ["  , ", 1, /at least one shop code/],
      ["ZZZZZZ", 1, /No shop has the code ZZZZZZ/],
      [closed.shopCode, 1, /closed shop/],
      [pending.shopCode, 1, /aren't activated yet/],
      [Array.from({ length: 11 }, () => "x").join(" "), 1, /aren't shop codes/],
      ["ZZZZZ2 ZZZZZ2 ZZZZZ3 ZZZZZ3", 1, /ZZZZZ2, ZZZZZ3 are there more than once/],
      [
        Array.from(
          { length: 101 },
          (_, i) => `ZZ${CODE_ALPHABET[Math.floor(i / 30)] ?? ""}${CODE_ALPHABET[i % 30] ?? ""}ZZ`,
        ).join(" "),
        1,
        /Up to 100 shops in one batch \(this list has 101\)/,
      ],
    ];
    for (const [shops, tagsPerShop, message] of cases) {
      const err = await createTagBatch(support, { shops, tagsPerShop }, IP).catch(
        (e: unknown) => e,
      );
      expect(isAppError(err) && err.code, shops).toBe("VALIDATION");
      expect((err as Error).message, shops).toMatch(message);
    }
    const many = await Promise.all(Array.from({ length: 11 }, () => makeShop()));
    const err = await createTagBatch(
      support,
      { shops: many.map((s) => s.shopCode).join(","), tagsPerShop: 50 },
      IP,
    ).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/Up to 500 tags in one batch \(this would be 550\)/);
    const after = (
      await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(nfcTagBatches)
    )[0]?.n;
    expect(after).toBe(before);
  });

  it("only admin owner/support may write a batch (RLS), whatever the caller", async () => {
    const shop = await makeShop();
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect(
        await pgCode(() =>
          transaction(scope, (tx) =>
            insertBatch(scope, tx, { shopIds: [shop.id], tagsPerShop: 1 }),
          ),
        ),
        role,
      ).toBe("42501");
    }
  });
});

describe("[P2-14] batches: the job, the sheet and marking", () => {
  it("writes the batch, its job and its audit row; the job makes every tag, the sheet, and marks it ready once", async () => {
    const support = await admin("support");
    const [a, b] = [await makeShop(), await makeShop({ tradingName: "Bean There" })];
    const { batchId, tags } = await createTagBatch(
      support,
      { shops: `${b.shopCode}\n${a.shopCode}`, tagsPerShop: 2 },
      IP,
    );
    expect(tags).toBe(4);
    const [row] = await db().select().from(nfcTagBatches).where(eq(nfcTagBatches.id, batchId));
    expect(row).toMatchObject({ status: "generating", shopIds: [b.id, a.id], tagsPerShop: 2 });
    const jobs = await db()
      .select({ name: outbox.jobName, payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.queue, "pdf"), eq(outbox.jobName, "tag-batch")));
    expect(jobs.some((j) => JSON.stringify(j.payload).includes(batchId))).toBe(true);

    const result = await renderTagBatchJob({ batchId }, support);
    expect(result).toMatchObject({ batchId, written: 4, tags: 4 });
    const made = await batchTags(batchId);
    expect(made).toHaveLength(4);
    expect(made.every((t) => t.status === "generated" && isTagPublicId(t.publicId))).toBe(true);
    expect(made.filter((t) => t.shopId === a.id)).toHaveLength(2);
    const [ready] = await db().select().from(nfcTagBatches).where(eq(nfcTagBatches.id, batchId));
    expect(ready).toMatchObject({ status: "ready", sheetKey: tagSheetKey(batchId) });
    expect(await privateStorage.exists(tagSheetKey(batchId))).toBe(true);
    expect((await auditsFor(batchId)).map((r) => r.action).sort()).toEqual([
      "nfc_tag_batch.created",
      "nfc_tag_batch.tags_written",
    ]);

    // A retry after success changes nothing.
    expect(await renderTagBatchJob({ batchId }, support)).toEqual({ batchId, skipped: "ready" });
    expect(await batchTags(batchId)).toHaveLength(4);

    // The sheet: shop by shop in the typed order; each QR decodes to its own tag URL, which lands on its shop.
    const file = await privateStorage.get(tagSheetKey(batchId));
    const { raster, pageCount } = await renderPdfPage(file?.body ?? Buffer.alloc(0), { scale: 3 });
    expect(pageCount).toBe(1);
    for (let i = 0; i < 4; i += 1) {
      const c = sheetCell(i);
      const url = decodeQr(
        crop(
          raster,
          [c.x * 3, c.y * 3, CELL.width * 3, (QR_PT + 16) * 3].map(Math.floor) as [
            number,
            number,
            number,
            number,
          ],
        ),
      );
      const id = url?.split("/t/")[1] ?? "";
      expect(url).toBe(tagUrl(id, env().APP_URL));
      expect(await resolveTagShopCode(VISITOR, id)).toBe(i < 2 ? b.shopCode : a.shopCode);
    }
  });

  it("all or nothing: a job that fails half-way leaves no tags, and its retry writes the whole batch", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 6 }, IP);
    let n = 0;
    const first = newTagPublicId();
    const clash = (): string => (++n === 4 ? first : n === 1 ? first : newTagPublicId());
    expect(await pgCode(() => renderTagBatchJob({ batchId }, support, clash))).toBe("23505");
    expect(await batchTags(batchId)).toHaveLength(0);
    expect(
      (await db().select().from(nfcTagBatches).where(eq(nfcTagBatches.id, batchId)))[0]?.status,
    ).toBe("generating");
    expect(await renderTagBatchJob({ batchId }, support)).toMatchObject({ written: 6 });
    expect(await batchTags(batchId)).toHaveLength(6);
  });

  it("a batch of 500 tags is generated, with its 42-page sheet, within one job run", async () => {
    const support = await admin("owner");
    const shops = await Promise.all(Array.from({ length: 10 }, () => makeShop()));
    const { batchId } = await createTagBatch(
      support,
      { shops: shops.map((s) => s.shopCode).join(" "), tagsPerShop: 50 },
      IP,
    );
    const started = performance.now();
    const result = await renderTagBatchJob({ batchId }, support);
    const ms = performance.now() - started;
    expect(result).toMatchObject({ written: 500, tags: 500 });
    expect(new Set((await batchTags(batchId)).map((t) => t.publicId)).size).toBe(500);
    const file = await privateStorage.get(tagSheetKey(batchId));
    expect((await renderPdfPage(file?.body ?? Buffer.alloc(0), { scale: 0.2 })).pageCount).toBe(
      Math.ceil(500 / PER_PAGE),
    );
    expect(ms).toBeLessThan(60_000);
  }, 120_000);

  it("[P2-16] a removed admin's job, or one by a moderator, writes nothing and warns (it stays Generating…)", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 1 }, IP);
    skipped.calls = [];
    expect(await renderTagBatchJob({ batchId }, await admin("moderator"))).toEqual({
      batchId,
      skipped: "not-visible",
    });
    expect(await batchTags(batchId)).toHaveLength(0);
    expect(skipped.calls).toEqual([
      [
        expect.stringContaining("Tag batch skipped"),
        { queue: "pdf", job: "tag-batch", ids: { batchId } },
      ],
    ]);
  });

  it("[P2-16] the sheet download reads the batch without its lock: a running job doesn't hold it up", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 1 }, IP);
    const principal = await loadPrincipal({
      userId: support.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // The job's transaction, holding the batch row.
    const job = db().transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM nfc_tag_batches WHERE id = ${batchId} FOR UPDATE`);
      locked();
      await held;
    });
    await isLocked;
    try {
      const answer = await runAsPrincipal(principal, () =>
        Promise.race([
          downloadTagSheet(
            new Request(`http://localhost:3100/api/admin/tag-batches/${batchId}/sheet`),
            batchId,
          ).then((r) => r.status),
          new Promise<string>((r) =>
            setTimeout(() => {
              r("waited on the lock");
            }, 3_000),
          ),
        ]),
      );
      expect(answer).toBe(409);
    } finally {
      release();
      await job;
    }
  });

  it("marks one shop's tags shipped, then the whole batch active; only tags in an expected state move; audited", async () => {
    const support = await admin("support");
    const [a, b] = [await makeShop(), await makeShop()];
    const { batchId } = await createTagBatch(
      support,
      { shops: `${a.shopCode} ${b.shopCode}`, tagsPerShop: 3 },
      IP,
    );
    expect(
      await appCode(() => markTagBatch(support, { batchId, shopId: null, to: "shipped" }, IP)),
    ).toBe("CONFLICT");
    await renderTagBatchJob({ batchId }, support);
    expect(await markTagBatch(support, { batchId, shopId: a.id, to: "shipped" }, IP)).toEqual({
      moved: 3,
    });
    expect(await markTagBatch(support, { batchId, shopId: a.id, to: "shipped" }, IP)).toEqual({
      moved: 0,
    });
    const other = await makeShop();
    expect(
      await appCode(() => markTagBatch(support, { batchId, shopId: other.id, to: "active" }, IP)),
    ).toBe("NOT_FOUND");
    expect(await markTagBatch(support, { batchId, shopId: null, to: "active" }, IP)).toEqual({
      moved: 6,
    });
    expect((await batchTags(batchId)).every((t) => t.status === "active")).toBe(true);
    const actions = (await auditsFor(batchId)).map((r) => r.action);
    expect(actions.filter((x) => x === "nfc_tag_batch.marked_shipped")).toHaveLength(2);
    expect(actions).toContain("nfc_tag_batch.marked_active");
    // Activated batch tags are in service: the shop's kit lists them.
    const owner = await makeUser();
    await makeStaff(a.id, owner.id, "owner");
    const kit = await readShopTags(
      mintShopScope({ userId: owner.id, shopId: a.id, role: "owner" }),
    );
    expect(kit).toHaveLength(3);
  });

  it("the sheet download: 404 for a malformed or unknown batch, 409 while generating or missing, then a 303 to a 60 s signed URL; audited", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 1 }, IP);
    const get = (id: string) =>
      downloadTagSheet(new Request(`http://localhost:3100/api/admin/tag-batches/${id}/sheet`), id);
    const principal = await loadPrincipal({
      userId: support.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    await runAsPrincipal(principal, async () => {
      expect((await get("not-a-batch")).status).toBe(404);
      expect((await get(newId())).status).toBe(404);
      // Still generating (an upper-case id is the same batch): 409, try again shortly, nothing cached.
      const generating = await get(batchId.toUpperCase());
      expect(generating.status).toBe(409);
      expect(generating.headers.get("retry-after")).toBe("30");
      expect(generating.headers.get("cache-control")).toBe("private, no-store");
      expect(((await generating.json()) as { error: { code: string } }).error.code).toBe(
        "NOT_READY",
      );
      await renderTagBatchJob({ batchId }, support);
      const ready = await get(batchId);
      expect(ready.status).toBe(303);
      expect(ready.headers.get("location")).toMatch(
        new RegExp(`/tag-sheets/${batchId}\\.pdf\\?.*X-Amz-Expires=60`),
      );
      expect(ready.headers.get("cache-control")).toBe("private, no-store");
      // A ready batch whose file has gone from storage is "being prepared", not a broken link.
      vi.spyOn(privateStorage, "exists").mockResolvedValueOnce(false);
      expect((await get(batchId)).status).toBe(409);
      // Storage failing mid-download is a server error, not a quiet 404.
      vi.spyOn(privateStorage, "exists").mockRejectedValueOnce(new Error("storage down"));
      await expect(get(batchId)).rejects.toThrow("storage down");
    });
    const actions = (await auditsFor(batchId)).map((r) => r.action);
    expect(actions.filter((a) => a === "nfc_tag_batch.sheet_not_ready")).toHaveLength(1);
    expect(actions.filter((a) => a === "nfc_tag_batch.sheet_downloaded")).toHaveLength(3);
  });

  it("a ready batch never goes back, and its sheet key is fixed (nfc_tag_batches_guard)", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 1 }, IP);
    await renderTagBatchJob({ batchId }, support);
    expect(
      await pgCode(() =>
        db()
          .update(nfcTagBatches)
          .set({ status: "generating", sheetKey: null, readyAt: null })
          .where(eq(nfcTagBatches.id, batchId)),
      ),
    ).toBe("42501");
  });
});

describe("[P2-14] replacement requests (C-129)", () => {
  async function requested() {
    const support = await admin("support");
    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const ownerScope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const old = await makeNfcTag(shop.id);
    expect(await requestTagReplacement(ownerScope, old.id, IP)).toBe("requested");
    const [task] = await db()
      .select({ id: adminTasks.id })
      .from(adminTasks)
      .where(and(eq(adminTasks.nfcTagId, old.id), eq(adminTasks.status, "open")));
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 1 }, IP);
    await renderTagBatchJob({ batchId }, support);
    const [spare] = await batchTags(batchId);
    if (!task || !spare) throw new Error("setup");
    return { support, shop, ownerScope, old, taskId: task.id, spare };
  }

  const tag = async (id: string) =>
    (await db().select().from(nfcTags).where(eq(nfcTags.id, id)))[0];
  const task = async (id: string) =>
    (await db().select().from(adminTasks).where(eq(adminTasks.id, id)))[0];

  it("lists the open request with the shop's spares; sent → replaced closes it done, audited, and the old tag still lands on the shop", async () => {
    const w = await requested();
    const page = await readQrNfcPage(w.support);
    const listed = page.tasks.find((t) => t.id === w.taskId);
    expect(listed).toMatchObject({ shopCode: w.shop.shopCode, tagStatus: "replacement_requested" });
    expect(listed?.spares.map((s) => s.id)).toEqual([w.spare.id]);
    expect(page.batches.length).toBeGreaterThan(0);

    expect(await appCode(() => completeReplacement(w.support, { taskId: w.taskId }, IP))).toBe(
      "VALIDATION",
    );
    await sendReplacement(w.support, { taskId: w.taskId, tagId: w.spare.id }, IP);
    expect((await tag(w.old.id))?.status).toBe("replacement_sent");
    expect((await tag(w.spare.id))?.status).toBe("shipped");
    expect((await task(w.taskId))?.replacementTagId).toBe(w.spare.id);
    expect(
      await appCode(() => sendReplacement(w.support, { taskId: w.taskId, tagId: w.spare.id }, IP)),
    ).toBe("CONFLICT");
    const after = (await readQrNfcPage(w.support)).tasks.find((t) => t.id === w.taskId);
    expect(after?.sentTagLabel).toBeTruthy();
    expect(after?.spares).toEqual([]);

    await completeReplacement(w.support, { taskId: w.taskId }, IP);
    expect(await tag(w.spare.id)).toMatchObject({ status: "active" });
    expect(await tag(w.old.id)).toMatchObject({ status: "replaced", replacedBy: w.spare.id });
    expect(await task(w.taskId)).toMatchObject({ status: "done", closedBy: w.support.userId });
    expect(await resolveTagShopCode(VISITOR, w.old.publicId)).toBe(w.shop.shopCode);
    expect((await readShopTags(w.ownerScope)).map((t) => t.id)).toEqual([w.spare.id]);
    const actions = (await auditsFor(w.old.id)).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(["nfc_tag.replacement_sent", "nfc_tag.replaced"]),
    );
    expect(await appCode(() => cancelReplacement(w.support, { taskId: w.taskId }, IP))).toBe(
      "CONFLICT",
    );
  });

  it("cancel puts the old tag back to active (before or after sending); a sent spare stays the shop's, shipped", async () => {
    const w = await requested();
    await cancelReplacement(w.support, { taskId: w.taskId }, IP);
    expect((await tag(w.old.id))?.status).toBe("active");
    expect(await task(w.taskId)).toMatchObject({ status: "cancelled", closedBy: w.support.userId });

    const v = await requested();
    await sendReplacement(v.support, { taskId: v.taskId, tagId: v.spare.id }, IP);
    await cancelReplacement(v.support, { taskId: v.taskId }, IP);
    expect((await tag(v.old.id))?.status).toBe("active");
    expect((await tag(v.spare.id))?.status).toBe("shipped");
    expect((await auditsFor(v.old.id)).map((r) => r.action)).toContain(
      "nfc_tag.replacement_cancelled",
    );
  });

  it("refuses another shop's spare, writing nothing", async () => {
    const w = await requested();
    const v = await requested();
    expect(
      await appCode(() => sendReplacement(w.support, { taskId: w.taskId, tagId: v.spare.id }, IP)),
    ).toBe("VALIDATION");
    expect((await tag(v.spare.id))?.status).toBe("generated");
    expect((await tag(w.old.id))?.status).toBe("replacement_requested");
    expect((await task(w.taskId))?.replacementTagId).toBeNull();
  });

  it("a tag that moved on while the request was open: send, complete and cancel refuse (CONFLICT), writing nothing", async () => {
    const setStatus = (id: string, status: "active") =>
      db().update(nfcTags).set({ status }).where(eq(nfcTags.id, id));

    // Send: the old tag is no longer waiting; the spare isn't taken and the task isn't linked.
    const w = await requested();
    await setStatus(w.old.id, "active");
    expect(
      await appCode(() => sendReplacement(w.support, { taskId: w.taskId, tagId: w.spare.id }, IP)),
    ).toBe("CONFLICT");
    expect((await tag(w.spare.id))?.status).toBe("generated");
    expect((await task(w.taskId))?.replacementTagId).toBeNull();
    // Cancel: the old tag isn't waiting either; the task stays open.
    expect(await appCode(() => cancelReplacement(w.support, { taskId: w.taskId }, IP))).toBe(
      "CONFLICT",
    );
    expect((await task(w.taskId))?.status).toBe("open");

    // Complete: the new tag went live some other way; nothing changes.
    const v = await requested();
    await sendReplacement(v.support, { taskId: v.taskId, tagId: v.spare.id }, IP);
    await setStatus(v.spare.id, "active");
    expect(await appCode(() => completeReplacement(v.support, { taskId: v.taskId }, IP))).toBe(
      "CONFLICT",
    );
    expect((await tag(v.old.id))?.status).toBe("replacement_sent");
    expect((await task(v.taskId))?.status).toBe("open");

    // Complete: the old tag was put back in service; the new tag stays shipped.
    const u = await requested();
    await sendReplacement(u.support, { taskId: u.taskId, tagId: u.spare.id }, IP);
    await setStatus(u.old.id, "active");
    expect(await appCode(() => completeReplacement(u.support, { taskId: u.taskId }, IP))).toBe(
      "CONFLICT",
    );
    expect((await tag(u.spare.id))?.status).toBe("shipped");
    expect((await task(u.taskId))?.status).toBe("open");
  });

  /** Two open requests from one shop and one spare (P2-C close M1, M2). */
  async function requestedTwice() {
    const support = await admin("support");
    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const ownerScope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const olds = [await makeNfcTag(shop.id), await makeNfcTag(shop.id)];
    for (const old of olds)
      expect(await requestTagReplacement(ownerScope, old.id, IP)).toBe("requested");
    const tasks = await db()
      .select({ id: adminTasks.id, nfcTagId: adminTasks.nfcTagId })
      .from(adminTasks)
      .where(
        and(
          inArray(
            adminTasks.nfcTagId,
            olds.map((o) => o.id),
          ),
          eq(adminTasks.status, "open"),
        ),
      );
    const { batchId } = await createTagBatch(support, { shops: shop.shopCode, tagsPerShop: 1 }, IP);
    await renderTagBatchJob({ batchId }, support);
    const [spare] = await batchTags(batchId);
    const first = tasks.find((t) => t.nfcTagId === olds[0]?.id);
    const second = tasks.find((t) => t.nfcTagId === olds[1]?.id);
    if (!first || !second || !spare) throw new Error("setup");
    return { support, shop, olds, first: first.id, second: second.id, spare, batchId };
  }

  it("[P2-C close M1] one spare can't go to two open requests: the second is refused, writing nothing", async () => {
    const w = await requestedTwice();
    await sendReplacement(w.support, { taskId: w.first, tagId: w.spare.id }, IP);
    // The page no longer offers the sent spare to the other request.
    const page = await readQrNfcPage(w.support);
    expect(page.tasks.find((t) => t.id === w.second)?.spares).toEqual([]);
    const refused = await sendReplacement(
      w.support,
      { taskId: w.second, tagId: w.spare.id },
      IP,
    ).then(
      () => null,
      (err: unknown) => err,
    );
    expect(isAppError(refused) && refused.code).toBe("VALIDATION");
    expect(isAppError(refused) && refused.message).toBe(
      "That tag is already on its way for another request.",
    );
    expect((await task(w.second))?.replacementTagId).toBeNull();
    expect((await tag(w.olds[1]?.id ?? ""))?.status).toBe("replacement_requested");
    // The first request still completes.
    await completeReplacement(w.support, { taskId: w.first }, IP);
    expect((await task(w.first))?.status).toBe("done");
  });

  it("[P2-C close M1] the same spare sent to two open requests at once: one wins, the other is refused", async () => {
    const w = await requestedTwice();
    const other = await admin("owner");
    const results = await Promise.allSettled([
      sendReplacement(w.support, { taskId: w.first, tagId: w.spare.id }, IP),
      sendReplacement(other, { taskId: w.second, tagId: w.spare.id }, IP),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected");
    expect(isAppError(failed?.reason) && failed.reason.code).toBe("VALIDATION");
    const linked = [await task(w.first), await task(w.second)].filter(
      (t) => t?.replacementTagId === w.spare.id,
    );
    expect(linked).toHaveLength(1);
    // The guard and the index refuse a direct second link too.
    const loser = linked[0]?.id === w.first ? w.second : w.first;
    expect(
      await pgCode(() =>
        transaction(w.support, (tx) =>
          tx
            .update(adminTasks)
            .set({ replacementTagId: w.spare.id })
            .where(eq(adminTasks.id, loser)),
        ),
      ),
    ).toBe("23505");
  });

  it("[P2-C close M2] Mark active leaves a spare sent for an open request alone, and the request still completes", async () => {
    const w = await requestedTwice();
    await sendReplacement(w.support, { taskId: w.first, tagId: w.spare.id }, IP);
    expect(
      await markTagBatch(w.support, { batchId: w.batchId, shopId: null, to: "active" }, IP),
    ).toEqual({
      moved: 0,
    });
    expect((await tag(w.spare.id))?.status).toBe("shipped");
    await completeReplacement(w.support, { taskId: w.first }, IP);
    expect(await tag(w.spare.id)).toMatchObject({ status: "active" });
    expect((await task(w.first))?.status).toBe("done");
  });

  it("two admins completing the same request at once: one closes it, the other is told it's closed", async () => {
    const w = await requested();
    await sendReplacement(w.support, { taskId: w.taskId, tagId: w.spare.id }, IP);
    const other = await admin("owner");
    const results = await Promise.allSettled([
      completeReplacement(w.support, { taskId: w.taskId }, IP),
      completeReplacement(other, { taskId: w.taskId }, IP),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected");
    expect(isAppError(failed?.reason) && failed.reason.code).toBe("CONFLICT");
    expect((await task(w.taskId))?.status).toBe("done");
  });

  it("the guard: an admin can't link a tag of another shop, or relink, straight in the database", async () => {
    const w = await requested();
    const v = await requested();
    expect(
      await pgCode(() =>
        transaction(w.support, (tx) =>
          tx
            .update(adminTasks)
            .set({ replacementTagId: v.spare.id })
            .where(eq(adminTasks.id, w.taskId)),
        ),
      ),
    ).toBe("42501");
    expect(
      await db()
        .select({ id: adminTasks.id })
        .from(adminTasks)
        .where(inArray(adminTasks.id, [w.taskId]))
        .then((r) => r.length),
    ).toBe(1);
  });
});
