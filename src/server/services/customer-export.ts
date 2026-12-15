import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  customerExportFileName,
  EXPORT_LIMIT_MESSAGE,
  EXPORTS_PER_DAY,
} from "@/lib/customer-export";
import { newId } from "@/lib/id";
import type { PasskeyStepUpOptions, StepUpProof } from "@/lib/step-up-proof";
import { consumeStepUp } from "@/server/auth/step-up";
import { stepUp } from "@/server/auth/step-up-proof";
import type { ShopScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  countExportsSince,
  customerExportKey,
  type ExportRecord,
  insertPendingExport,
  readExport,
  readOpenExport,
  stampExportDownloaded,
} from "@/server/repos/customer-exports";
import { limiterRedis } from "@/server/security/rate-limit";
import { audit } from "@/server/services/audit";

/**
 * The owner's customer CSV export (P2-03, PRODUCT §14; SECURITY §2 re-auth, §4 CSV; design check 29 Nov in the
 * P2-03 brief). Owner only (the caller's authorize and RLS both say so):
 *   1. request: a fresh step-up grant (TOTP, 5 min, single use) or REAUTH_REQUIRED; at most EXPORTS_PER_DAY per
 *      shop; one export being prepared per shop (a second request is told "already being prepared"). The job's
 *      payload is the export id only.
 *   2. the worker writes `exports/<shopId>/<id>.csv` to the private bucket (customer-export-job.ts).
 *   3. download: a one-time token (32 random bytes, 15 min, bound to export + user + shop; only its hash is a
 *      Redis key) that the page POSTs in a form body (never a URL); the route re-checks the owner, uses the token
 *      up and streams the file as an attachment, `no-store`.
 * Audit: requested, ready (worker), downloaded.
 */

export { EXPORT_LIMIT_MESSAGE, EXPORTS_PER_DAY };
export const DOWNLOAD_TOKEN_SEC = 15 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNIQUE_VIOLATION = "23505";

export type ExportRequestResult =
  { status: "queued"; exportId: string } | { status: "already-preparing"; exportId: string };

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = e.cause?.code ?? e.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Today's allowance as the dialog shows it before asking for the code (P4-10, FOLLOWUPS L129): how many exports the
 * shop has left in the last 24 hours, and whether one is still being prepared (that one is picked up again, limit or
 * not). Owner only.
 */
export async function readExportAllowance(
  scope: ShopScope,
  now: Date = new Date(),
): Promise<{ left: number; preparing: boolean }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const [open, used] = await Promise.all([
    readOpenExport(scope),
    countExportsSince(scope, new Date(now.getTime() - DAY_MS)),
  ]);
  return { left: Math.max(0, EXPORTS_PER_DAY - used), preparing: open !== null };
}

/**
 * The export's step-up: the allowance first, so at the limit the owner is told before the authenticator code is
 * checked (and the code is not spent); then the proof (a TOTP code, or a passkey in two calls: C-118, P5-07),
 * which stores the 5-minute single-use grant. `code` is shorthand for `proof: { code }`.
 */
export async function stepUpForExport(
  scope: ShopScope,
  input: { sessionId: string | undefined; ip: string; now?: Date } & (
    { code: string } | { proof: StepUpProof }
  ),
): Promise<{ confirmed: true } | PasskeyStepUpOptions> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const sessionId = input.sessionId;
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  const allowance = await readExportAllowance(scope, input.now ?? new Date());
  if (allowance.left === 0 && !allowance.preparing) {
    throw new AppError("RATE_LIMITED", EXPORT_LIMIT_MESSAGE);
  }
  return stepUp({
    target: { sessionId, userId: scope.userId, shopId: scope.shopId, purpose: "customer-export" },
    proof: "proof" in input ? input.proof : { code: input.code },
    ip: input.ip,
  });
}

export async function requestCustomerExport(
  scope: ShopScope,
  input: { sessionId: string | undefined; ip: string; now?: Date },
): Promise<ExportRequestResult> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const sessionId = input.sessionId;
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  const now = input.now ?? new Date();
  const open = await readOpenExport(scope);
  if (open) return { status: "already-preparing", exportId: open.id };
  if ((await countExportsSince(scope, new Date(now.getTime() - DAY_MS))) >= EXPORTS_PER_DAY) {
    throw new AppError("RATE_LIMITED", EXPORT_LIMIT_MESSAGE);
  }
  const exportId = newId();
  try {
    await transaction(scope, async (tx) => {
      // The row first: a parallel request waits on it and then gets the unique violation, so it never uses up
      // a grant for nothing. The grant is checked last, inside the transaction: without one nothing is kept.
      await insertPendingExport(scope, exportId, tx);
      if (
        !(await consumeStepUp({
          sessionId,
          userId: scope.userId,
          shopId: scope.shopId,
          purpose: "customer-export",
        }))
      ) {
        throw new AppError(
          "REAUTH_REQUIRED",
          "Please confirm it's you with your authenticator app first.",
        );
      }
      await writeOutbox(scope, tx, "exports", "customer-list", { exportId });
      await audit(tx, {
        actor: scope,
        action: "customer.export_requested",
        entity: "customer_export",
        entityId: exportId,
        ip: input.ip,
      });
    });
  } catch (err) {
    if (pgCode(err) !== UNIQUE_VIOLATION) throw err;
    const winner = await readOpenExport(scope);
    if (winner) return { status: "already-preparing", exportId: winner.id };
    // The other request finished or failed in between: nothing is being prepared now; ask again.
    throw new AppError("CONFLICT");
  }
  return { status: "queued", exportId };
}

/** What the page shows about one export (no file key, no requester). */
export type ExportState = {
  exportId: string;
  status: ExportRecord["status"];
  requestedAt: Date;
  rowCount: number | null;
  /** Ready and the file still there (the sweep removes it after 24 hours). */
  downloadable: boolean;
};

export function exportState(row: ExportRecord): ExportState {
  return {
    exportId: row.id,
    status: row.status,
    requestedAt: row.requestedAt,
    rowCount: row.rowCount,
    downloadable: row.status === "ready" && row.fileKey !== null,
  };
}

export async function readExportState(scope: ShopScope, exportId: string): Promise<ExportState> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const row = await readExport(scope, exportId);
  if (!row) throw new AppError("NOT_FOUND");
  return exportState(row);
}

type TokenBinding = { exportId: string; userId: string; shopId: string };

const tokenKey = (token: string): string =>
  `${env().REDIS_KEY_PREFIX}export-dl:${createHash("sha256").update(token, "utf8").digest("hex")}`;

/** A one-time download token for a ready export of the scoped shop. */
export async function issueExportDownload(
  scope: ShopScope,
  exportId: string,
): Promise<{ token: string; expiresInSec: number }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const row = await readExport(scope, exportId);
  // Only the owner who requested it (and stepped up for it) gets the file; another owner exports for themselves.
  if (!row || row.requestedBy !== scope.userId || row.status !== "ready" || row.fileKey === null)
    throw new AppError("NOT_FOUND");
  const token = randomBytes(32).toString("base64url");
  const binding: TokenBinding = { exportId: row.id, userId: scope.userId, shopId: scope.shopId };
  try {
    await limiterRedis().set(tokenKey(token), JSON.stringify(binding), "EX", DOWNLOAD_TOKEN_SEC);
  } catch (err) {
    log().warn({ err }, "export download token not stored: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
  return { token, expiresInSec: DOWNLOAD_TOKEN_SEC };
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Uses the token up. The binding must name this user and shop, or the token is spent and refused. */
async function takeToken(scope: ShopScope, token: string): Promise<string | null> {
  if (!TOKEN.test(token)) return null;
  let raw: string | null;
  try {
    raw = await limiterRedis().getdel(tokenKey(token));
  } catch (err) {
    log().warn({ err }, "export download refused: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
  if (!raw) return null;
  const b = JSON.parse(raw) as Partial<TokenBinding>;
  return b.userId === scope.userId && b.shopId === scope.shopId && typeof b.exportId === "string"
    ? b.exportId
    : null;
}

export type ExportFile = { fileName: string; body: Buffer };

/**
 * The file for a token: NOT_FOUND for an unknown, used, expired or foreign token, an export that isn't ready,
 * or a file the sweep already removed. Stamps the download and audits it in one transaction before the bytes go.
 */
export async function downloadCustomerExport(
  scope: ShopScope,
  token: string,
  ip: string,
): Promise<ExportFile> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const exportId = await takeToken(scope, token);
  if (!exportId)
    throw new AppError("NOT_FOUND", "That download link has expired. Please download it again.");
  const row = await readExport(scope, exportId);
  // Only the key this row's file can have: a stored key that differs is never followed.
  const key = row ? customerExportKey(row) : null;
  if (!row || row.status !== "ready" || row.fileKey !== key || key === null) {
    throw new AppError("NOT_FOUND", "That export is no longer available. Please export again.");
  }
  const stored = await privateStorage.get(key);
  if (!stored)
    throw new AppError("NOT_FOUND", "That export is no longer available. Please export again.");
  await transaction(scope, async (tx) => {
    if (!(await stampExportDownloaded(scope, row.id, tx))) throw new AppError("NOT_FOUND");
    await audit(tx, {
      actor: scope,
      action: "customer.export_downloaded",
      entity: "customer_export",
      entityId: row.id,
      meta: { rows: row.rowCount },
      ip,
    });
  });
  return { fileName: customerExportFileName(row.requestedAt), body: stored.body };
}
