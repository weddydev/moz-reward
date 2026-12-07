import "server-only";
import { parseShopId } from "@/lib/brand";
import { requireAdminRole, requireShopRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope, ShopScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { presignInvoiceDownload, privateStorage } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { invoicePdfKey, readInvoice } from "@/server/repos/invoices";
import { ipLimit, limiterRedis, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { audit } from "./audit";
import { errorResponse } from "./receipt-download";

/**
 * Invoice PDF downloads (P2-09 design "Downloads"): the admin's (`/api/admin/invoices/<id>`, owner/finance) and the
 * shop owner's (`/api/shops/<shopId>/invoices/<id>`, owner role, the invoice's shop only; the invoice mail links
 * here, sign-in first). GET only.
 *
 * Order: per-IP limit → authorisation → per-user limit (30/min) → the scoped read and its audit row (one
 * transaction) → a 303 to a presigned GET (60 s, attachment, no-store). Limits fail closed (money records). An
 * invoice that doesn't exist, isn't the caller's, or has a malformed id gets the same 404. No PDF yet → 409 "being
 * prepared"; for an admin that is also the "re-run PDF" path (design LOW item): one `pdf:invoice` row under the
 * admin's own scope, at most once per invoice per REGEN_EVERY_SEC, for a job whose producer was removed.
 */

export const INVOICE_DOWNLOAD_LIMITS = {
  ip: { max: 120, windowSec: 60 },
  user: { max: 30, windowSec: 60 },
} as const;

export const REGEN_EVERY_SEC = 600;
export const NOT_READY_RETRY_SEC = 30;

export type InvoiceDownload = { kind: "admin" } | { kind: "shop"; shopId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that invoice." } },
    { status: 404, headers: NO_STORE },
  );

const notReady = (): Response =>
  Response.json(
    {
      error: {
        code: "NOT_READY",
        message: "This invoice is being prepared. Please try again in a minute.",
      },
    },
    { status: 409, headers: { ...NO_STORE, "Retry-After": String(NOT_READY_RETRY_SEC) } },
  );

const seeOther = (location: string): Response =>
  new Response(null, { status: 303, headers: { Location: location, ...NO_STORE } });

/** One `pdf:invoice` request per invoice per REGEN_EVERY_SEC; Redis down → nothing written (retry later). */
const regenSlotKey = (invoiceId: string) =>
  `${env().REDIS_KEY_PREFIX}invoice-pdf-regen:${invoiceId}`;

async function firstRegenRequest(invoiceId: string): Promise<boolean> {
  try {
    return (
      (await limiterRedis().set(regenSlotKey(invoiceId), "1", "EX", REGEN_EVERY_SEC, "NX")) === "OK"
    );
  } catch (err) {
    log().warn({ invoiceId, err }, "invoice pdf regeneration skipped: redis unavailable");
    return false;
  }
}

async function releaseRegenSlot(invoiceId: string): Promise<void> {
  try {
    await limiterRedis().del(regenSlotKey(invoiceId));
  } catch (err) {
    log().warn({ invoiceId, err }, "invoice pdf regeneration slot not released: redis unavailable");
  }
}

type Found = { key: string; number: string; ready: boolean } | null;

/**
 * The scoped read, then (outside any transaction, P2-16) the storage check and, for an admin with no PDF, the
 * regeneration slot in Redis, then the audit row and the regeneration request in one transaction: a slow storage
 * or Redis call never holds a database connection or its snapshot open.
 * admin-scope: an audited download of one invoice by id (owner/finance), not a cross-shop listing.
 */
async function readForDownload(
  scope: AdminScope | ShopScope,
  invoiceId: string,
  ip: string,
): Promise<Found> {
  const row = await transaction(scope, (tx) => readInvoice(scope, invoiceId, tx));
  // RLS lets a shop owner read only their own shop's invoices; the route's shop must match too.
  if (!row || (scope.kind === "shop" && row.shopId !== scope.shopId)) return null;
  // Only the key this invoice's file can have: a stored key that differs is never followed.
  const key = invoicePdfKey(row);
  const ready = row.pdfKey === key && (await privateStorage.exists(key));
  const regen = !ready && scope.kind === "admin" && (await firstRegenRequest(row.id));
  // The read and the audit row are two transactions a few milliseconds apart (accepted, P2-16 step A review): the
  // audit records an access the read has just authorised, and nothing is served before it commits.
  await transaction(scope, async (tx) => {
    await audit(tx, {
      actor: scope,
      action: ready ? "invoice.download" : "invoice.download_not_ready",
      entity: "invoice",
      entityId: row.id,
      meta: { shopId: row.shopId, number: row.number },
      ip,
    });
    if (regen) {
      await writeOutbox(scope, tx, "pdf", "invoice", { invoiceId: row.id });
      log().info({ invoiceId: row.id, shopId: row.shopId }, "invoice pdf regeneration requested");
    }
  }).catch(async (err: unknown) => {
    // Nothing was written: give the slot back so the next download asks again (not 10 minutes later).
    if (regen) await releaseRegenSlot(row.id);
    throw err;
  });
  return { key, number: row.number, ready };
}

export async function downloadInvoicePdf(
  request: Request,
  which: InvoiceDownload,
  invoiceId: string,
): Promise<Response> {
  try {
    const ip = clientIp(request.headers);
    const perIp = ipLimit("invoice-pdf", ip, INVOICE_DOWNLOAD_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const principal = await currentPrincipal();
    let scope: AdminScope | ShopScope;
    if (which.kind === "admin") {
      scope = await requireAdminRole(["owner", "finance"], principal);
    } else {
      const shopId = parseShopId(which.shopId);
      if (!shopId) return notFound();
      scope = await requireShopRole(shopId, ["owner"], principal);
    }
    await limitOrThrow({
      key: userKey("invoice-pdf", scope.userId),
      ...INVOICE_DOWNLOAD_LIMITS.user,
      onError: "closed",
    });
    if (!UUID.test(invoiceId)) return notFound();
    const found = await readForDownload(scope, invoiceId.toLowerCase(), ip);
    if (!found) return notFound();
    if (!found.ready) return notReady();
    return seeOther(await presignInvoiceDownload(found.key, `invoice-${found.number}.pdf`));
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
