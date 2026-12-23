import "server-only";
import type { AuditAction } from "@/lib/audit-catalog";
import { systemScope, type SystemScope, type TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { privateStorage } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction, withScope } from "@/server/repos/_base";
import {
  dsarFilesOfUser,
  isActiveCustomerAdmin,
  markDsarSwept,
  readAccountState,
  readDataRequestForJob,
} from "@/server/repos/data-requests";
import {
  deleteErasureNotice,
  eraseCustomerRow,
  type ErasureCounts,
  readErasureNotice,
  readyListingPhotosOfUser,
  readyReceiptPhotosOfUser,
} from "@/server/repos/erasure";
import { opsAlert } from "@/server/security/alert";
import { audit } from "@/server/services/audit";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { dsarFileKey } from "./dsar-export-job";
import { discardUploadsNow } from "./images-pipeline";

/**
 * `exports:customer-erase` (P2-13 step E, PRODUCT §17, COMPLIANCE §2; plan §6). The one erasure routine: the admin
 * owner's "Erase now" queues it today; self-service deletion and `/delete-account` (P5-01) queue the same job with
 * the customer's scope. The payload is the deletion request's id only; the account comes from the row. The job runs
 * as whoever asked (re-checked: an admin must still be an active admin owner; a customer must be the account), and
 * the definer `customer_erase` does the work in one transaction with the `deletion-confirmed` mail's outbox row.
 * After the commit the account's stored files go: ready DSAR exports [11] and receipt photos. That cleanup also runs
 * for an account found already erased, so a retry after a crash finishes it.
 */

const JOB_SCOPE = systemScope("worker: customer erasure (one account, from the deletion request)");

export type ErasureJobResult =
  | { requestId: string; erased: true; counts: ErasureCounts; files: number }
  | { requestId: string; already: true; files: number }
  | { requestId: string; refused: "invalid" | "not_pending" | "admin" | "sole_owner" }
  | { requestId: string; failed: "scope_mismatch" | "requester_not_admin" };

async function auditSystem(
  scope: SystemScope,
  entry: { action: AuditAction; entityId: string; meta?: Record<string, unknown> },
): Promise<void> {
  await withScope(scope, (q) => audit(q, { actor: scope, entity: "user", ...entry }));
}

/**
 * Deletes an erased account's stored files (idempotent): ready DSAR exports, receipt photos and (P4-01) listing
 * photos with their public copies. `onRemoved` hears of each file as it goes, so a caller can still count the ones
 * deleted before a failure.
 */
export async function removeErasedFiles(
  scope: SystemScope,
  userId: string,
  onRemoved?: () => void,
): Promise<number> {
  let files = 0;
  const removed = (): void => {
    files += 1;
    onRemoved?.();
  };
  for (const r of await dsarFilesOfUser(scope, userId)) {
    // Only the key this row's file can have is deleted; a row with any other key is just cleared.
    if (r.fileKey === dsarFileKey(r)) await privateStorage.delete(r.fileKey);
    if (await markDsarSwept(scope, r.id)) removed();
  }
  for (const photosOf of [readyReceiptPhotosOfUser, readyListingPhotosOfUser])
    for (const photo of await photosOf(scope, userId))
      if ((await discardUploadsNow(scope, [photo], "erased")) > 0) removed();
  return files;
}

export async function runCustomerEraseJob(
  { requestId }: { requestId: string },
  scope: TenantScope,
): Promise<ErasureJobResult> {
  const sys = JOB_SCOPE;
  const row = await readDataRequestForJob(sys, requestId);
  if (row?.kind !== "deletion") return { requestId, refused: "invalid" };
  const allowed =
    (scope.kind === "admin" && scope.role === "owner") ||
    (scope.kind === "customer" && scope.userId === row.userId);
  if (!allowed) {
    // Never reachable through the app (the service queues it as the admin owner or the customer themself).
    log().error({ requestId, scope: scope.kind }, "erasure: job scope may not erase this account");
    return { requestId, failed: "scope_mismatch" };
  }
  if (scope.kind === "admin" && !(await isActiveCustomerAdmin(sys, scope.userId, ["owner"]))) {
    log().warn({ requestId }, "erasure: the requesting admin is no longer an active admin owner");
    return { requestId, failed: "requester_not_admin" };
  }

  return eraseRequest(requestId, { userId: scope.userId, kind: scope.kind });
}

/**
 * The erasure itself, for a request whose requester was checked: the definer, the confirmation mail's outbox row
 * and the audit row in one transaction, then the stored files. Shared with the backstop sweep (P5-01,
 * erasure-backstop.ts), which erases as the system for a customer's own request (`by.kind` "system"). `onErased` is
 * called once the erasure is committed, before the stored files, whose deletion may still fail.
 */
export async function eraseRequest(
  requestId: string,
  by: { userId: string | null; kind: "admin" | "customer" | "system" },
  onErased?: () => void,
): Promise<Exclude<ErasureJobResult, { failed: string }>> {
  const sys = JOB_SCOPE;
  const done = await transaction(sys, async (tx) => {
    const result = await eraseCustomerRow(sys, tx, requestId);
    if (result.outcome === "erased") {
      await writeOutbox(sys, tx, "email", "deletion-confirmed", { requestId });
      await audit(tx, {
        actor: sys,
        action: "customer.erase",
        entity: "user",
        entityId: result.userId,
        meta: { requestId, by: by.userId, byKind: by.kind, counts: result.counts },
      });
    }
    return result;
  });

  if (done.outcome === "erased") onErased?.();
  if (done.outcome === "erased" || done.outcome === "already") {
    // The Market's cached visitor pages drop the erased seller's listings at once (P4-01 review L6).
    if (done.outcome === "erased") await bumpMarketFeed();
    const files = await removeErasedFiles(sys, done.userId);
    return done.outcome === "erased"
      ? { requestId, erased: true, counts: done.counts, files }
      : { requestId, already: true, files };
  }
  if (done.userId) {
    await auditSystem(sys, {
      action: "customer.erase_refused",
      entityId: done.userId,
      meta: { requestId, reason: done.outcome },
    });
  }
  if (done.outcome === "sole_owner" || done.outcome === "admin") {
    opsAlert("erasure.refused", { requestId, reason: done.outcome });
  }
  return { requestId, refused: done.outcome };
}

/**
 * `email:deletion-confirmed`: to the erased account's old address, kept in `erasure_notices` until this mail goes
 * (then forgotten). Sent once: a retry after the send finds no address.
 */
export async function sendDeletionConfirmedMail(requestId: string): Promise<{ sent: boolean }> {
  const sys = JOB_SCOPE;
  const notice = await readErasureNotice(sys, requestId);
  if (!notice) return { sent: false };
  const row = await readDataRequestForJob(sys, requestId);
  const account = row ? await readAccountState(sys, row.userId) : null;
  if (row?.status !== "completed" || !account?.erasedAt) {
    await deleteErasureNotice(sys, requestId);
    return { sent: false };
  }
  const outcome = await sendTemplateFromJob("deletion-confirmed", notice.email, {
    completedOn: row.finishedAt ?? account.erasedAt,
  });
  await deleteErasureNotice(sys, requestId);
  return { sent: outcome.status === "sent" };
}
