import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { strToU8 } from "fflate";
import type { AuditAction } from "@/lib/audit-catalog";
import { DSAR_DOWNLOAD_PATH, DSAR_FILE_DAYS, dsarCsv } from "@/lib/dsar";
import { systemScope, type SystemScope, type TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { privateStorage } from "@/server/integrations/storage";
import { type ZipEntry, zipEntries } from "@/server/jobs/dsar-zip";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { notify } from "@/server/notifications/notify";
import { transaction, withScope } from "@/server/repos/_base";
import { hasPendingSelfDeletion } from "@/server/repos/account-deletion";
import {
  dsarFilesToSweep,
  endDataRequest,
  failStaleDsarExports,
  finishDsarExport,
  isActiveCustomerAdmin,
  markDsarSwept,
  readAccountState,
  readDataRequestForJob,
  setDsarLink,
} from "@/server/repos/data-requests";
import { DSAR_SOURCES, type OpenPhone, readDsarData, readDsarFiles } from "@/server/repos/dsar";
import { forgetStaleErasureNotices } from "@/server/repos/erasure";
import { opsAlert } from "@/server/security/alert";
import { openField } from "@/server/security/field-crypto";
import {
  fieldKeyring,
  listingPhoneContext,
  profilePhoneContext,
} from "@/server/security/field-keys";
import { audit } from "@/server/services/audit";

/**
 * `exports:dsar-export` (P2-13 step C, PRODUCT §17, COMPLIANCE §2.7; plan §5). One customer's copy of their data:
 * the payload is the request id only; the user comes from the row. The job runs as the admin or customer who asked
 * (the outbox row's scope, re-checked against the row; an admin must still be an active owner or support), reads
 * every source with the worker role, and writes one zip to the private bucket: `data.json`, one CSV per category,
 * `about.txt` and the stored files (receipt PDFs and photos, listing photos). Over 200 MB it fails and alerts (support answers by
 * hand). Ready → an in-app notice and `email:data-export-ready`, whose job mints the link token when it sends.
 * Erasure race [11]: an erased account's request is cancelled; after the upload the account is checked again and
 * the file deleted if it was erased meanwhile.
 */

const JOB_SCOPE = systemScope("worker: DSAR export (one user, from the request row)");
/** The largest zip the job writes (plan §5). */
export const DSAR_MAX_BYTES = 200 * 1024 * 1024;
const DAY_MS = 24 * 3_600_000;
export const DSAR_FILE_TTL_MS = DSAR_FILE_DAYS * DAY_MS;
/** A pending export older than this is failed: its job died (retries are spent within minutes). */
export const DSAR_STALE_MS = 2 * 3_600_000;

export const dsarFileKey = (row: { userId: string; id: string }): string =>
  `dsar/${row.userId}/${row.id}.zip`;

export type DsarExportResult =
  | { requestId: string; bytes: number; files: number }
  | {
      requestId: string;
      skipped: "not-found" | "not-export" | "not-pending" | "lost-race" | "erased-after";
    }
  | { requestId: string; cancelled: "erased" }
  | { requestId: string; failed: "scope_mismatch" | "requester_not_admin" | "too_large" };

async function auditSystem(
  scope: SystemScope,
  entry: { action: AuditAction; entityId: string; meta?: Record<string, unknown> },
): Promise<void> {
  await withScope(scope, (q) => audit(q, { actor: scope, entity: "data_request", ...entry }));
}

async function fail(
  scope: SystemScope,
  requestId: string,
  failure: "scope_mismatch" | "requester_not_admin" | "too_large",
): Promise<DsarExportResult> {
  if (await endDataRequest(scope, requestId, { status: "failed", failure })) {
    await auditSystem(scope, {
      action: "data_request.failed",
      entityId: requestId,
      meta: { failure },
    });
    opsAlert("dsar.failed", { requestId, failure });
  }
  return { requestId, failed: failure };
}

const ABOUT = (madeAt: Date, missing: number): string =>
  [
    "Your Moz Rewards data",
    "",
    `Made on ${madeAt.toISOString()} (UTC).`,
    "",
    "data.json holds everything; each CSV file holds one category of it, for spreadsheets.",
    `Categories: ${DSAR_SOURCES.map((s) => s.category).join(", ")}.`,
    "files/ holds your receipt PDFs, receipt photos and marketplace listing photos.",
    "",
    "Other people's details are left out: where a shop's team member wrote a note, made a decision or viewed",
    "your phone number, you see the shop and their role, not who they are.",
    "Fraud checks still open are not included while they are looked into (Data Protection Act 2018, Sch. 2",
    "para. 2); closed ones are.",
    ...(missing > 0
      ? [
          "",
          `${String(missing)} stored file(s) could not be found and are missing; ask us and we will look.`,
        ]
      : []),
    "",
    "Questions: reply to the email that brought you this file.",
    "",
  ].join("\r\n");

/**
 * The zip for one user: data.json, one CSV per category, about.txt and files/. Null when over the cap. Streamed
 * (P2-C close M5): one stored file is held at a time and the archive stays in chunks, never one copied buffer.
 */
async function buildZip(
  userId: string,
  madeAt: Date,
  maxBytes: number,
): Promise<{ chunks: Uint8Array[]; bytes: number; files: number } | null> {
  const openPhone: OpenPhone = (of, sealed) =>
    openField(
      fieldKeyring(),
      sealed,
      of.kind === "profile" ? profilePhoneContext(of.id) : listingPhoneContext(of.id),
    );
  const data = await readDsarData(JOB_SCOPE, userId, openPhone);
  const stored = await readDsarFiles(JOB_SCOPE, userId);
  let missing = 0;
  let files = 0;
  async function* entries(): AsyncGenerator<ZipEntry> {
    const json = JSON.stringify({ madeAt: madeAt.toISOString(), data }, null, 2);
    yield { path: "data.json", bytes: strToU8(json), level: 6 };
    for (const source of DSAR_SOURCES) {
      const csv = dsarCsv(source.columns, data[source.category] ?? []);
      yield { path: `${source.category}.csv`, bytes: strToU8(csv), level: 6 };
    }
    for (const f of stored) {
      const object = await privateStorage.get(f.key);
      if (!object) {
        missing += 1;
        continue;
      }
      files += 1;
      // PDFs and WebP/AVIF are already compressed: stored as they are.
      yield { path: f.path, bytes: object.body, level: 0 };
    }
    yield { path: "about.txt", bytes: strToU8(ABOUT(madeAt, missing)), level: 6 };
  }
  const zipped = await zipEntries(entries(), maxBytes);
  return zipped ? { ...zipped, files } : null;
}

export async function runDsarExportJob(
  { requestId }: { requestId: string },
  scope: TenantScope,
  opts: { maxBytes?: number; now?: () => Date } = {},
): Promise<DsarExportResult> {
  const sys = JOB_SCOPE;
  const row = await readDataRequestForJob(sys, requestId);
  if (!row) return { requestId, skipped: "not-found" };
  if (row.kind !== "export") return { requestId, skipped: "not-export" };
  if (row.status !== "pending") return { requestId, skipped: "not-pending" };
  const expectedKind = row.source === "admin" ? "admin" : row.source === "self" ? "customer" : null;
  if (scope.kind !== expectedKind || scope.userId !== row.requestedBy) {
    // Never reachable through the app (the request wrote both); refuse rather than export under the wrong name.
    log().error(
      { requestId, scope: scope.kind },
      "dsar export: job scope does not match the request",
    );
    return fail(sys, requestId, "scope_mismatch");
  }
  if (scope.kind === "admin" && !(await isActiveCustomerAdmin(sys, scope.userId))) {
    return fail(sys, requestId, "requester_not_admin");
  }
  const account = await readAccountState(sys, row.userId);
  if (!account || account.erasedAt) {
    if (await endDataRequest(sys, requestId, { status: "cancelled" })) {
      await auditSystem(sys, {
        action: "data_request.cancelled",
        entityId: requestId,
        meta: { reason: "erased" },
      });
    }
    return { requestId, cancelled: "erased" };
  }

  const madeAt = (opts.now ?? (() => new Date()))();
  const zip = await buildZip(row.userId, madeAt, opts.maxBytes ?? DSAR_MAX_BYTES);
  if (!zip) return fail(sys, requestId, "too_large");
  const key = dsarFileKey(row);
  await privateStorage.put(key, zip.chunks, "application/zip");

  const finishedAt = await transaction(sys, async (tx) => {
    const at = await finishDsarExport(sys, tx, requestId, key);
    if (!at) return null;
    const availableUntil = new Date(at.getTime() + DSAR_FILE_TTL_MS);
    await notify(sys, tx, [row.userId], {
      type: "data_export_ready",
      payload: { requestId, availableUntil: availableUntil.toISOString() },
      dedupe: { key: `dsar-ready:${requestId}`, createdAt: at },
    });
    await writeOutbox(sys, tx, "email", "data-export-ready", { requestId });
    await audit(tx, {
      actor: sys,
      action: "data_request.ready",
      entity: "data_request",
      entityId: requestId,
      meta: { bytes: zip.bytes, files: zip.files },
    });
    return at;
  });
  if (!finishedAt) {
    // Cancelled (erasure) or timed out meanwhile: the file goes, the row keeps its state.
    await privateStorage.delete(key);
    return { requestId, skipped: "lost-race" };
  }
  // [11] An erasure that committed after the account check above and before the finish never saw this file.
  const after = await readAccountState(sys, row.userId);
  if (!after || after.erasedAt) {
    await privateStorage.delete(key);
    await markDsarSwept(sys, requestId);
    return { requestId, skipped: "erased-after" };
  }
  return { requestId, bytes: zip.bytes, files: zip.files };
}

const sha256Hex = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/**
 * `email:data-export-ready`: mints the link token when the mail really goes (a deferred mail mints nothing; a
 * retried one replaces the earlier hash, so only the newest mail's link works) and sends it to the account's
 * address. Nothing is sent for an export that is no longer downloadable or an erased account.
 */
export async function sendDsarReadyMail(
  requestId: string,
  now: Date = new Date(),
): Promise<{ sent: boolean }> {
  const sys = JOB_SCOPE;
  const row = await readDataRequestForJob(sys, requestId);
  if (row?.kind !== "export" || row.status !== "ready" || !row.fileKey || !row.finishedAt)
    return { sent: false };
  const expiresAt = new Date(row.finishedAt.getTime() + DSAR_FILE_TTL_MS);
  if (expiresAt <= now) return { sent: false };
  const account = await readAccountState(sys, row.userId);
  if (!account || account.erasedAt) return { sent: false };
  // P5-01 (plan §2 [11]): no fresh link for an account whose own deletion is under way.
  if (await hasPendingSelfDeletion(sys, row.userId)) return { sent: false };
  const outcome = await sendTemplateFromJob("data-export-ready", account.email, async () => {
    const token = randomBytes(32).toString("base64url");
    if (!(await setDsarLink(sys, requestId, { tokenHash: sha256Hex(token), expiresAt }))) {
      throw new Error("data-export-ready: the export stopped being downloadable");
    }
    const url = new URL(DSAR_DOWNLOAD_PATH, env().APP_URL);
    url.hash = `${requestId}.${token}`;
    return { url: url.toString(), expiresAt };
  });
  return { sent: outcome.status === "sent" };
}

const SWEEP_BATCH = 200;

/**
 * `scheduled:dsar-exports-sweep` (hourly): deletes export files 7 days after they were ready (with their links),
 * fails pending exports whose job never finished (alerted: support answers them by hand in time), and forgets an
 * erased account's old address kept past 7 days because its confirmation never went (P2-13 step E).
 */
export async function sweepDsarExports(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ swept: number; timedOut: number; forgotten: number }> {
  let swept = 0;
  const before = new Date(now.getTime() - DSAR_FILE_TTL_MS);
  for (;;) {
    const due = await dsarFilesToSweep(scope, before, SWEEP_BATCH);
    for (const r of due) {
      // Only the key this row's file can have is deleted; a row with any other key is just cleared.
      if (r.fileKey === dsarFileKey(r)) await privateStorage.delete(r.fileKey);
      if (await markDsarSwept(scope, r.id)) swept += 1;
    }
    if (due.length < SWEEP_BATCH) break;
  }
  const stale = await failStaleDsarExports(scope, new Date(now.getTime() - DSAR_STALE_MS));
  for (const requestId of stale) {
    await auditSystem(scope, {
      action: "data_request.failed",
      entityId: requestId,
      meta: { failure: "timed_out" },
    });
    opsAlert("dsar.failed", { requestId, failure: "timed_out" });
  }
  const forgotten = await forgetStaleErasureNotices(scope, before);
  return { swept, timedOut: stale.length, forgotten };
}
