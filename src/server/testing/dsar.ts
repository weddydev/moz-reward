import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { dataRequestDueAt } from "@/lib/customer-admin";
import { DSAR_FILE_DAYS } from "@/lib/dsar";
import { newId } from "@/lib/id";
import { testOwnerDb as db } from "@/server/db/client";
import { dataComplaints, dataRequests, users } from "@/server/db/schema";
import { privateStorage } from "@/server/integrations/storage";
import { dsarFileKey } from "@/server/jobs/dsar-export-job";

/** The E2E export's one file (the real zip's contents: tests/integration/dsar-export.test.ts). */
export const STUB_DSAR_README = "Moz Rewards E2E stub data export\n";

/**
 * Test-only (APP_ENV=test): a ready DSAR export for the account with this email, as `exports:dsar-export` and
 * `email:data-export-ready` leave it (P2-13 step G3; E2E runs no worker and the web process has no system pool).
 * A small real zip at the request's real key, the row `ready` with the link's token hash and a 7-day expiry, written
 * as the owner (the guard only fences the web role's inserts). Returns the request id and the link's token, which
 * the E2E puts in the page's fragment like the email does. Null for an unknown email.
 */
export async function makeReadyDsarExport(
  email: string,
): Promise<{ requestId: string; token: string } | null> {
  const [user] = await db()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1);
  if (!user) return null;
  const id = newId();
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const fileKey = dsarFileKey({ userId: user.id, id });
  const zip = zipSync({ "README.txt": strToU8(STUB_DSAR_README) });
  await privateStorage.put(fileKey, Buffer.from(zip), "application/zip");
  await db()
    .insert(dataRequests)
    .values({
      id,
      userId: user.id,
      kind: "export",
      source: "self",
      requestedBy: user.id,
      requestedAt: now,
      // The guard sets it from requested_at whatever is sent.
      dueAt: dataRequestDueAt(now),
      status: "ready",
      finishedAt: now,
      fileKey,
      linkTokenHash: createHash("sha256").update(token, "utf8").digest("hex"),
      linkExpiresAt: new Date(now.getTime() + DSAR_FILE_DAYS * 86_400_000),
    });
  return { requestId: id, token };
}

/**
 * Test-only (APP_ENV=test): one open data protection complaint for this account (P5-01, C-314), so an E2E can open
 * the admin complaint page without filing one through the form. Written as the owner; the guard sets `ack_due_at`.
 * Returns the complaint's id.
 */
export async function seedDataComplaint(userId: string): Promise<{ complaintId: string }> {
  const id = newId();
  await db()
    .insert(dataComplaints)
    .values({ id, userId, about: "other", details: "Route table complaint (test only)." });
  return { complaintId: id };
}
