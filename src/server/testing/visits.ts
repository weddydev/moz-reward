import "server-only";
/**
 * Approved visits for tests and the test-only seeding API (P1-12): a real point request approved through the
 * approvals service by the shop's owner, so the ledger, membership counters, rewards and receipt are exactly
 * what production writes (never hand-built rows that could drift from the service).
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { customerExportHead, customerExportLine } from "@/lib/customer-export";
import { newId } from "@/lib/id";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  customerExports,
  customerProfiles,
  memberships,
  pointRequests,
  receipts,
  shopStaff,
} from "@/server/db/schema";
import { privateStorage } from "@/server/integrations/storage";
import { transaction } from "@/server/repos/_base";
import { customerExportKey } from "@/server/repos/customer-exports";
import { receiptPdfKey } from "@/server/repos/receipts";
import { type ApproveResult, approveRequest } from "@/server/services/approvals";
import { makeCustomerProfile, makeMembership, makeStaff, makeUser } from "./factories";

/** P1-15 (test API `approve-visit`): the user's current membership of the shop, or null. */
export async function currentMembership(
  shopId: string,
  userId: string,
): Promise<typeof memberships.$inferSelect | null> {
  const [row] = await db()
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.shopId, shopId),
        eq(memberships.userId, userId),
        isNull(memberships.leftAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The shop's owner as an approver (the first owner on the team, or a new one). */
async function ownerOf(shopId: string) {
  const [row] = await db()
    .select({ userId: shopStaff.userId })
    .from(shopStaff)
    .where(and(eq(shopStaff.shopId, shopId), eq(shopStaff.role, "owner")))
    .limit(1);
  const userId = row?.userId ?? (await makeStaff(shopId, (await makeUser()).id, "owner")).userId;
  return mintShopScope({ userId, shopId, role: "owner" });
}

/**
 * One approved visit of `member` at its shop: a pending request made `agoMs` before now (default 1 minute; it
 * must be inside the 24 h window), approved by the owner with the given amount and items.
 */
export async function approvedVisit(
  member: { id: string; userId: string; shopId: string },
  opts: { amountPence?: number; items?: string[]; agoMs?: number; seen?: boolean } = {},
): Promise<Extract<ApproveResult, { outcome: "approved" }>> {
  const scope = await ownerOf(member.shopId);
  const [request] = await db()
    .insert(pointRequests)
    .values({
      membershipId: member.id,
      userId: member.userId,
      shopId: member.shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - (opts.agoMs ?? 60_000)),
    })
    .returning({ id: pointRequests.id });
  if (!request) throw new Error("approvedVisit: no request");
  const result = await transaction(scope, (tx) =>
    approveRequest(
      scope,
      { requestId: request.id, amountPence: opts.amountPence ?? null, items: opts.items ?? null },
      tx,
    ),
  );
  if (result.outcome !== "approved") throw new Error(`approvedVisit: ${result.outcome}`);
  // P1-15: a seeded history visit is already celebrated (`seen`), so no moment opens over the page under test.
  if (opts.seen)
    await db()
      .update(pointRequests)
      .set({ seenAt: new Date() })
      .where(eq(pointRequests.id, request.id));
  return result;
}

/**
 * P2-A close (code review M1, test API `shop.openRequests`): a new member of the shop, named `name`, with one open
 * request asked `agoMs` ago, so a spec can fill the Overview's queue past its five rows without n member devices.
 */
export async function openRequestFrom(
  shopId: string,
  name: string,
  agoMs: number,
): Promise<{ requestId: string }> {
  const user = await makeUser({ name, password: null });
  await makeCustomerProfile(user.id, { fullName: name });
  const membership = await makeMembership(user.id, shopId);
  const [request] = await db()
    .insert(pointRequests)
    .values({
      membershipId: membership.id,
      userId: user.id,
      shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - agoMs),
    })
    .returning({ id: pointRequests.id });
  if (!request) throw new Error("openRequestFrom: no request");
  return { requestId: request.id };
}

/** What the E2E download stores per receipt (the E2E server runs no worker; real rendering is integration-tested). */
export const STUB_RECEIPT_PDF = Buffer.from(
  "%PDF-1.7\n% Moz Rewards E2E stub receipt\n%%EOF\n",
  "latin1",
);

/**
 * P1-12: the worker's `pdf:receipt` result for every receipt of a shop, for E2E: a stub file in the private
 * bucket at the receipt's key, and the key recorded on the row. Returns how many receipts got one.
 */
export async function storeStubReceiptPdfs(shopId: string): Promise<number> {
  const rows = await db()
    .select({ id: receipts.id, shopId: receipts.shopId })
    .from(receipts)
    .where(eq(receipts.shopId, shopId));
  for (const row of rows) {
    const key = receiptPdfKey(row);
    await privateStorage.put(key, STUB_RECEIPT_PDF, "application/pdf");
    await db().update(receipts).set({ pdfKey: key }).where(eq(receipts.id, row.id));
  }
  return rows.length;
}

/**
 * P2-03: the worker's `exports:customer-list` result for every pending export of a shop, for E2E (no worker runs
 * there, and the web process has no `system` pool, P0-20). Like `storeStubReceiptPdfs`: the file the job would
 * write (same header and line builders, same private-bucket key, the shop's active members in joined order) and
 * the row marked ready as `finishExport` does. The job itself (columns, scoping, batches, owner re-check) is
 * covered by tests/integration/customer-actions.test.ts. Returns how many exports were made ready.
 */
export async function storeStubCustomerExports(shopId: string): Promise<number> {
  const pending = await db()
    .select({ id: customerExports.id, shopId: customerExports.shopId })
    .from(customerExports)
    .where(and(eq(customerExports.shopId, shopId), eq(customerExports.status, "pending")));
  if (pending.length === 0) return 0;
  const members = await db()
    .select({
      name: customerProfiles.fullName,
      joinedAt: memberships.joinedAt,
      visits: memberships.purchaseCount,
      lastVisitAt: memberships.lastVisitAt,
      birthdayDay: customerProfiles.birthdayDay,
      birthdayMonth: customerProfiles.birthdayMonth,
    })
    .from(memberships)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, memberships.userId))
    .where(
      and(
        eq(memberships.shopId, shopId),
        isNull(memberships.leftAt),
        isNull(customerProfiles.erasedAt),
      ),
    )
    .orderBy(asc(memberships.joinedAt), asc(memberships.id));
  const body = Buffer.from(
    [
      customerExportHead(),
      ...members.map((m) => customerExportLine({ ...m, totalSpendPence: 0 })),
    ].join(""),
    "utf8",
  );
  for (const row of pending) {
    const key = customerExportKey(row);
    await privateStorage.put(key, body, "text/csv; charset=utf-8");
    await db()
      .update(customerExports)
      .set({ status: "ready", finishedAt: sql`now()`, rowCount: members.length, fileKey: key })
      .where(and(eq(customerExports.id, row.id), eq(customerExports.status, "pending")));
  }
  return pending.length;
}

/**
 * P4-10 (FOLLOWUPS L129): uses up `count` of the shop's daily exports as failed ones requested by its owner a minute
 * apart, so an E2E can open the export dialog at the limit without five TOTP rounds. Returns how many were written.
 */
export async function spendCustomerExports(shopId: string, count: number): Promise<number> {
  const [owner] = await db()
    .select({ userId: shopStaff.userId })
    .from(shopStaff)
    .where(and(eq(shopStaff.shopId, shopId), eq(shopStaff.role, "owner")))
    .limit(1);
  if (!owner) return 0;
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    await db()
      .insert(customerExports)
      .values({
        shopId,
        requestedBy: owner.userId,
        status: "failed",
        finishedAt: new Date(now),
        failure: "timed_out",
        requestedAt: new Date(now - (i + 1) * 60_000),
      });
  }
  return count;
}
