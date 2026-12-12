import "server-only";
import { BATCH_LIMITS, parseShopCodes, REGENERATE_AFTER_MIN, tagLabel } from "@/lib/nfc-tag";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, isAppError } from "@/server/errors";
import {
  presignTagSheetDownload,
  privateStorage,
  tagSheetKey,
} from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import { readFailedFileRefs, readFailedFileRefsChunked } from "@/server/repos/file-jobs";
import {
  closeTask,
  linkReplacementTag,
  listOpenReplacementTasks,
  listSpareTags,
  lockTask,
  moveTag,
  retireTag,
  type TaskRow,
} from "@/server/repos/nfc-tags";
import {
  type BatchStatus,
  type BatchSummary,
  insertBatch,
  listBatches,
  lockBatch,
  readBatch,
  readBatchStatuses,
  markBatchTags,
  type MarkTarget,
  readTagLabels,
  shopsByCodes,
  takeOverStuckBatch,
} from "@/server/repos/tag-batches";
import { ipLimit, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { audit } from "@/server/services/audit";
import { errorResponse } from "@/server/services/receipt-download";

/**
 * Admin QR & NFC (P2-14, PRODUCT §16, docs/phases/P2-14-plan.md): batches of tag IDs with printable sheets, marking
 * tags shipped/active, and the shops' replacement requests (C-129). Admin owner/support only (the actions'
 * `requireAdminRole` and RLS). Every write is one transaction with its audit row.
 */

const list = (xs: readonly string[]): string => xs.join(", ");

export type QrNfcTask = {
  id: string;
  shopName: string;
  shopCode: string;
  tagLabel: string;
  tagStatus: string;
  requestedByName: string | null;
  requestedAt: Date;
  /** The linked new tag's label once "mark sent" has run, else null. */
  sentTagLabel: string | null;
  /** Spare tags of the shop "mark sent" can pick (id + label). */
  spares: { id: string; label: string; status: "generated" | "shipped" }[];
};

/** `failed`: generating, and its newest job failed for good (fix-qa-1212): Regenerate is offered at once. */
export type QrNfcBatch = BatchSummary & { failed: boolean };
export type QrNfcPage = { tasks: QrNfcTask[]; batches: QrNfcBatch[] };

/** The page's data: open replacement requests (with each shop's spares) and the latest 50 batches. */
export async function readQrNfcPage(scope: AdminScope): Promise<QrNfcPage> {
  return adminRead(scope, { entity: "nfc_tag", reason: "qr-nfc.page" }, async (tx) => {
    const tasks = await listOpenReplacementTasks(scope, tx);
    const shopIds = [...new Set(tasks.map((t) => t.shopId))];
    const [spares, batches] = await Promise.all([
      listSpareTags(scope, tx, shopIds),
      listBatches(scope, tx, 50),
    ]);
    // A spare already on its way for an open request isn't offered to another (P2-C close M1).
    const sent = new Set(tasks.flatMap((t) => (t.replacementTagId ? [t.replacementTagId] : [])));
    const linked = new Map(
      (await listLinkedLabels(scope, tx, tasks)).map((l) => [l.taskId, l.label] as const),
    );
    // Refs only of batches this read returned (M4), never ids from the request.
    const failed = await readFailedFileRefsChunked(
      scope,
      "pdf/tag-batch",
      batches.filter((b) => b.status === "generating").map((b) => b.id),
      tx,
    );
    return {
      batches: batches.map((b) => ({ ...b, failed: failed.has(b.id) })),
      tasks: tasks.map((t) => ({
        id: t.id,
        shopName: t.shopName,
        shopCode: t.shopCode,
        tagLabel: tagLabel({ tagUid: t.tagUid, publicId: t.tagPublicId }),
        tagStatus: t.tagStatus,
        requestedByName: t.requestedByName,
        requestedAt: t.requestedAt,
        sentTagLabel: linked.get(t.id) ?? null,
        spares: spares
          .filter((s) => s.shopId === t.shopId && !sent.has(s.id))
          .map((s) => ({ id: s.id, label: tagLabel(s), status: s.status })),
      })),
    };
  });
}

/** Labels of the tags already linked to the open tasks (a linked tag is shipped, so not a spare any more). */
async function listLinkedLabels(
  scope: AdminScope,
  tx: Transaction,
  tasks: { id: string; shopId: string; replacementTagId: string | null }[],
): Promise<{ taskId: string; label: string }[]> {
  const wanted = tasks.flatMap((t) =>
    t.replacementTagId ? [{ taskId: t.id, tagId: t.replacementTagId }] : [],
  );
  if (wanted.length === 0) return [];
  const labels = await readTagLabels(
    scope,
    tx,
    wanted.map((w) => w.tagId),
  );
  return wanted.flatMap((w) => {
    const label = labels.get(w.tagId);
    return label ? [{ taskId: w.taskId, label }] : [];
  });
}

// ---------------------------------------------------------------- batches

/**
 * A new batch: the typed shop codes must all be shops that exist and are activated and not closed, each once;
 * 1–100 shops × 1–50 tags, at most 500 tags. Writes the batch row, the `pdf:tag-batch` job and the audit row in
 * one transaction; the job writes the tags and the sheet.
 * admin-scope: an audited admin write; the shop lookup reads only the shops the admin typed.
 */
export async function createTagBatch(
  scope: AdminScope,
  input: { shops: string; tagsPerShop: number },
  ip: string,
): Promise<{ batchId: string; tags: number }> {
  const parsed = parseShopCodes(input.shops);
  if (parsed.invalid.length)
    throw new AppError("VALIDATION", `These aren't shop codes: ${list(parsed.invalid)}.`);
  if (parsed.duplicates.length)
    throw new AppError(
      "VALIDATION",
      `List each shop once: ${list(parsed.duplicates)} ${parsed.duplicates.length === 1 ? "is" : "are"} there more than once.`,
    );
  if (parsed.codes.length === 0) throw new AppError("VALIDATION", "Enter at least one shop code.");
  if (parsed.codes.length > BATCH_LIMITS.maxShops)
    throw new AppError(
      "VALIDATION",
      `Up to ${String(BATCH_LIMITS.maxShops)} shops in one batch (this list has ${String(parsed.codes.length)}).`,
    );
  const total = parsed.codes.length * input.tagsPerShop;
  if (total > BATCH_LIMITS.maxTotal)
    throw new AppError(
      "VALIDATION",
      `Up to ${String(BATCH_LIMITS.maxTotal)} tags in one batch (this would be ${String(total)}).`,
    );
  return transaction(scope, async (tx) => {
    const found = await shopsByCodes(scope, tx, parsed.codes);
    const byCode = new Map<string, (typeof found)[number]>(found.map((s) => [s.shopCode, s]));
    const unknown = parsed.codes.filter((c) => !byCode.has(c));
    if (unknown.length) throw new AppError("VALIDATION", `No shop has the code ${list(unknown)}.`);
    const closed = found.filter((s) => s.status === "closed").map((s) => s.shopCode);
    if (closed.length)
      throw new AppError("VALIDATION", `No tags for a closed shop: ${list(closed)}.`);
    const pending = found.filter((s) => s.status === "pending").map((s) => s.shopCode);
    if (pending.length)
      throw new AppError("VALIDATION", `These shops aren't activated yet: ${list(pending)}.`);
    const shopIds = parsed.codes.flatMap((c) => {
      const s = byCode.get(c);
      return s ? [s.id] : [];
    });
    const batchId = await insertBatch(scope, tx, { shopIds, tagsPerShop: input.tagsPerShop });
    await writeOutbox(scope, tx, "pdf", "tag-batch", { batchId });
    await audit(tx, {
      actor: scope,
      action: "nfc_tag_batch.created",
      entity: "nfc_tag_batch",
      entityId: batchId,
      meta: { shops: shopIds.length, tagsPerShop: input.tagsPerShop, tags: total },
      ip,
    });
    return { batchId, tags: total };
  });
}

/**
 * Marks a batch's tags (or one shop's tags of it) shipped or active; tags already further on are left alone.
 * Returns how many moved (0 is not an error: the page says nothing needed marking).
 * admin-scope: an audited admin write of one batch's tags.
 */
export async function markTagBatch(
  scope: AdminScope,
  input: { batchId: string; shopId: string | null; to: MarkTarget },
  ip: string,
): Promise<{ moved: number }> {
  return transaction(scope, async (tx) => {
    const batch = await lockBatch(scope, tx, input.batchId);
    if (!batch) throw new AppError("NOT_FOUND");
    if (batch.status !== "ready")
      throw new AppError("CONFLICT", "This batch is still being generated.");
    if (input.shopId && !batch.shopIds.includes(input.shopId)) throw new AppError("NOT_FOUND");
    const moved = await markBatchTags(scope, tx, input);
    await audit(tx, {
      actor: scope,
      action:
        input.to === "shipped" ? "nfc_tag_batch.marked_shipped" : "nfc_tag_batch.marked_active",
      entity: "nfc_tag_batch",
      entityId: input.batchId,
      meta: { shopId: input.shopId, moved },
      ip,
    });
    return { moved };
  });
}

/**
 * "Regenerate" (P2-16, P2-C close code review L1; F1 verdict in docs/plans/P2-16.md): a batch stuck "generating" for
 * `REGENERATE_AFTER_MIN` minutes (its producer lost owner/support before the job ran, or the job was lost) is taken
 * over by the clicking admin. One transaction: the batch locked, its producer changed to this admin, a fresh
 * `pdf:tag-batch` job written under this admin's scope (the job re-checks the role: RLS reads the live
 * `admin_members` row), and the audit row naming the old and new producer. A second click (or a second tab) by the
 * same admin waits on the lock, then finds the batch already theirs and fresh: no second job (`queued: false`).
 * admin-scope: an audited admin write of the one batch the admin regenerates.
 */
export async function regenerateTagBatch(
  scope: AdminScope,
  input: { batchId: string },
  ip: string,
): Promise<{ queued: boolean }> {
  return transaction(scope, async (tx) => {
    const batch = await lockBatch(scope, tx, input.batchId);
    if (!batch) throw new AppError("NOT_FOUND");
    if (batch.status === "ready")
      throw new AppError("CONFLICT", "This batch is ready: there's nothing to regenerate.");
    // fix-qa-1212 M6: a batch whose newest job failed for good is taken over at once (no 10-minute wait), still
    // under the batch lock; the new job makes it "not failed" again, so a second click finds nothing to take over.
    const failed = (await readFailedFileRefs(scope, "pdf/tag-batch", [batch.id], tx)).has(batch.id);
    if (!(await takeOverStuckBatch(scope, tx, batch.id, failed ? 0 : REGENERATE_AFTER_MIN))) {
      // Already regenerated by this admin, moments ago (a double click): the job is on its way.
      if (batch.createdBy === scope.userId && batch.updatedAt.getTime() > batch.createdAt.getTime())
        return { queued: false };
      throw new AppError(
        "CONFLICT",
        `This batch is still being generated. If it isn't ready ${String(REGENERATE_AFTER_MIN)} minutes after it started, you can regenerate it.`,
      );
    }
    await writeOutbox(scope, tx, "pdf", "tag-batch", { batchId: batch.id });
    await audit(tx, {
      actor: scope,
      action: "nfc_tag_batch.regenerated",
      entity: "nfc_tag_batch",
      entityId: batch.id,
      meta: {
        oldProducer: batch.createdBy,
        newProducer: scope.userId,
        reason: failed ? "failed" : "stuck",
      },
      ip,
    });
    return { queued: true };
  });
}

/**
 * The page's status poll (P2-16, P2-C close code review L2): `{ id, status, readyAt }` of up to 20 batches, under
 * the owner/support RLS policy; a generating batch whose newest job failed for good is `failed` (fix-qa-1212), asked
 * only for the ids the RLS read returned. No audit row (operational metadata, not a SECURITY §3 shop-data read; DECISIONS
 * 6 Dec "P2-16 K: batch status read"). Unknown ids are simply missing from the answer.
 * admin-scope: operational metadata of at most 20 batches (no shop data); the action checks the role and the limit.
 */
export async function readTagBatchStatuses(
  scope: AdminScope,
  input: { ids: readonly string[] },
): Promise<BatchStatusView[]> {
  const rows = await readBatchStatuses(scope, [
    ...new Set(input.ids.map((id) => id.toLowerCase())),
  ]);
  const failed = await readFailedFileRefsChunked(
    scope,
    "pdf/tag-batch",
    rows.filter((r) => r.status === "generating").map((r) => r.id),
  );
  return rows.map((r) => (failed.has(r.id) ? { ...r, status: "failed" } : r));
}

export type BatchStatusView = Omit<BatchStatus, "status"> & {
  status: BatchStatus["status"] | "failed";
};

/** Per-IP and per-admin limits on sheet downloads (fail closed: the sheet lists shops' names and codes). */
export const TAG_SHEET_LIMITS = {
  ip: { max: 120, windowSec: 60 },
  user: { max: 30, windowSec: 60 },
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

/**
 * `GET /api/admin/tag-batches/[id]/sheet`: admin owner/support; 303 to a 60 s presigned GET of the batch's sheet
 * (audited), 409 while the batch is being generated, 404 for an unknown batch.
 * admin-scope: an audited admin download of one batch's sheet.
 */
export async function downloadTagSheet(request: Request, batchId: string): Promise<Response> {
  try {
    const ip = clientIp(request.headers);
    const perIp = ipLimit("tag-sheet", ip, TAG_SHEET_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const scope = await requireAdminRole(["owner", "support"], await currentPrincipal());
    await limitOrThrow({
      key: userKey("tag-sheet", scope.userId),
      ...TAG_SHEET_LIMITS.user,
      onError: "closed",
    });
    if (!UUID.test(batchId)) throw new AppError("NOT_FOUND");
    const id = batchId.toLowerCase();
    const key = await transaction(scope, async (tx) => {
      const batch = await readBatch(scope, tx, id);
      if (!batch) throw new AppError("NOT_FOUND");
      const ready = batch.status === "ready" && batch.sheetKey === tagSheetKey(id);
      await audit(tx, {
        actor: scope,
        action: ready ? "nfc_tag_batch.sheet_downloaded" : "nfc_tag_batch.sheet_not_ready",
        entity: "nfc_tag_batch",
        entityId: id,
        ip,
      });
      return ready ? tagSheetKey(id) : null;
    });
    if (!key || !(await privateStorage.exists(key)))
      return Response.json(
        {
          error: {
            code: "NOT_READY",
            message: "This sheet is being prepared. Please try again in a minute.",
          },
        },
        { status: 409, headers: { ...NO_STORE, "Retry-After": "30" } },
      );
    const url = await presignTagSheetDownload(key, `nfc-tags-${id.slice(0, 8)}.pdf`);
    return new Response(null, { status: 303, headers: { Location: url, ...NO_STORE } });
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}

// ---------------------------------------------------------------- replacement requests (C-129)

async function openTask(
  scope: AdminScope,
  tx: Transaction,
  taskId: string,
): Promise<TaskRow & { nfcTagId: string }> {
  const task = await lockTask(scope, tx, taskId);
  if (!task?.nfcTagId) throw new AppError("NOT_FOUND");
  if (task.status !== "open") throw new AppError("CONFLICT", "This request is already closed.");
  return { ...task, nfcTagId: task.nfcTagId };
}

/**
 * "Mark sent": the spare tag being posted (one of the same shop's generated/shipped tags) becomes `shipped` and is
 * linked to the task, and the old tag becomes `replacement_sent`. Once per task, and a spare goes to one open request at a time.
 * admin-scope: an audited admin write of one shop's tags and one task.
 */
export async function sendReplacement(
  scope: AdminScope,
  input: { taskId: string; tagId: string },
  ip: string,
): Promise<void> {
  await transaction(scope, async (tx) => {
    const task = await openTask(scope, tx, input.taskId);
    if (task.replacementTagId)
      throw new AppError("CONFLICT", "A new tag is already on its way for this request.");
    const spare = await moveTag(scope, tx, {
      tagId: input.tagId,
      shopId: task.shopId,
      from: ["generated", "shipped"],
      to: "shipped",
    });
    if (!spare) throw new AppError("VALIDATION", "Pick a spare tag of this shop.");
    try {
      await linkReplacementTag(scope, tx, task.id, input.tagId);
    } catch (err) {
      // P2-C close M1: one spare, one open request (guard + admin_tasks_open_replacement_uq).
      const pg = pgError(err);
      if (pg.code === PG.UNIQUE_VIOLATION && pg.constraint === "admin_tasks_open_replacement_uq")
        throw new AppError("VALIDATION", "That tag is already on its way for another request.");
      throw err;
    }
    const old = await moveTag(scope, tx, {
      tagId: task.nfcTagId,
      shopId: task.shopId,
      from: ["replacement_requested"],
      to: "replacement_sent",
    });
    if (!old) throw new AppError("CONFLICT", "The old tag is no longer waiting for a replacement.");
    await audit(tx, {
      actor: scope,
      action: "nfc_tag.replacement_sent",
      entity: "nfc_tag",
      entityId: task.nfcTagId,
      meta: { taskId: task.id, newTagId: input.tagId },
      ip,
    });
  });
}

/**
 * "Mark replaced": the new tag is at the counter. It becomes `active`, the old tag `replaced` (pointing at it, one
 * hop), and the task `done` (closed by this admin).
 * admin-scope: an audited admin write of one shop's tags and one task.
 */
export async function completeReplacement(
  scope: AdminScope,
  input: { taskId: string },
  ip: string,
): Promise<void> {
  await transaction(scope, async (tx) => {
    const task = await openTask(scope, tx, input.taskId);
    if (!task.replacementTagId) throw new AppError("VALIDATION", "Mark the new tag sent first.");
    const live = await moveTag(scope, tx, {
      tagId: task.replacementTagId,
      shopId: task.shopId,
      from: ["shipped", "generated"],
      to: "active",
    });
    if (!live) throw new AppError("CONFLICT", "The new tag has moved on since it was sent.");
    const retired = await retireTag(scope, tx, {
      oldId: task.nfcTagId,
      newId: task.replacementTagId,
      shopId: task.shopId,
    });
    if (!retired)
      throw new AppError("CONFLICT", "The old tag is no longer waiting for its replacement.");
    if (!(await closeTask(scope, tx, task.id, "done"))) throw new AppError("CONFLICT");
    await audit(tx, {
      actor: scope,
      action: "nfc_tag.replaced",
      entity: "nfc_tag",
      entityId: task.nfcTagId,
      meta: { taskId: task.id, newTagId: task.replacementTagId },
      ip,
    });
  });
}

/**
 * "Cancel": the old tag goes back to `active` and the task is `cancelled`. A linked new tag stays the shop's spare
 * (shipped).
 * admin-scope: an audited admin write of one shop's tag and one task.
 */
export async function cancelReplacement(
  scope: AdminScope,
  input: { taskId: string },
  ip: string,
): Promise<void> {
  await transaction(scope, async (tx) => {
    const task = await openTask(scope, tx, input.taskId);
    const back = await moveTag(scope, tx, {
      tagId: task.nfcTagId,
      shopId: task.shopId,
      from: ["replacement_requested", "replacement_sent"],
      to: "active",
    });
    if (!back)
      throw new AppError("CONFLICT", "The old tag is no longer waiting for a replacement.");
    if (!(await closeTask(scope, tx, task.id, "cancelled"))) throw new AppError("CONFLICT");
    await audit(tx, {
      actor: scope,
      action: "nfc_tag.replacement_cancelled",
      entity: "nfc_tag",
      entityId: task.nfcTagId,
      meta: { taskId: task.id },
      ip,
    });
  });
}
