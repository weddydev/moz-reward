import "server-only";
import { COMPLAINT, COMPLAINT_MESSAGES, type ComplaintAbout } from "@/lib/complaints";
import { newId } from "@/lib/id";
import type { AdminScope, CustomerScope, SystemScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  type ComplaintDetail,
  countOwnUnresolved,
  insertOwnComplaint,
  listOwnComplaintRows,
  listUnresolvedComplaints,
  type OwnComplaint,
  openComplaintsDueBy,
  progressComplaintRow,
  readComplaintRow,
  type UnresolvedComplaintItem,
} from "@/server/repos/complaints";
import { readOpenDataRequest } from "@/server/repos/data-requests";
import { lockOwnAccount } from "@/server/repos/memberships";
import { opsAlert } from "@/server/security/alert";
import { limitOrThrow } from "@/server/security/rate-limit";
import { requireRole } from "@/server/services/applications";
import { audit } from "@/server/services/audit";

/*
 * Data protection complaints (P5-01 step E, C-314; COMPLIANCE 2.5-01, `docs/compliance/COMPLAINTS_PROCESS.md`; plan
 * docs/plans/p5-01.md §6 + §13 and its design check [17]–[28]). The signed-in customer makes a complaint about how
 * their data was handled; an admin owner or support acknowledges it (in writing, outside the app, within 30 days) and
 * closes it. Migration 0140's guard enforces every limit again; the text never leaves the detail view, the customer's
 * own DSAR export, or the row itself (audit meta and alerts carry the id only).
 */

/** The database's own message (Drizzle wraps the Postgres error, whose text is its cause). */
const dbMessage = (err: unknown): string => {
  const cause = (err as { cause?: { message?: unknown } }).cause;
  return typeof cause?.message === "string" ? cause.message : String(err);
};

/** The admin roles that handle complaints (the same as data requests: owner and support). */
export const COMPLAINT_HANDLERS = ["owner", "support"] as const;

/** How many unresolved complaints the requests page lists (far beyond the expected volume). */
export const UNRESOLVED_COMPLAINTS_MAX = 200;

export type ComplaintMade = { id: string; createdAt: Date; ackDueAt: Date };

/**
 * The signed-in customer makes a complaint. Refused while their account is being deleted, past 5 unresolved, or more
 * than once a minute (the action adds 3 a day). `burst` is injectable for tests.
 */
export async function makeOwnComplaint(
  scope: CustomerScope,
  input: { about: ComplaintAbout; details: string; ip: string },
  burst: typeof limitOrThrow = limitOrThrow,
): Promise<ComplaintMade> {
  await burst({
    key: `complaints:burst:${scope.userId}`,
    max: 1,
    windowSec: COMPLAINT.burstWindowSec,
    onError: "closed",
  });
  if (await readOpenDataRequest(scope, scope.userId, "deletion")) {
    throw new AppError("CONFLICT", COMPLAINT_MESSAGES.deleting);
  }
  if ((await countOwnUnresolved(scope)) >= COMPLAINT.maxUnresolved) {
    throw new AppError("CONFLICT", COMPLAINT_MESSAGES.tooMany);
  }
  let made: ComplaintMade;
  try {
    made = await transaction(scope, async (tx) => {
      // KEY SHARE on the caller's users row (0113): an erasure first → we wait, then see it and refuse; we first →
      // the erasure waits for our commit, then removes the text (security review MEDIUM 2).
      if (!(await lockOwnAccount(scope, tx)))
        throw new AppError("CONFLICT", COMPLAINT_MESSAGES.deleting);
      const row = await insertOwnComplaint(scope, tx, {
        id: newId(),
        about: input.about,
        details: input.details,
      });
      await audit(tx, {
        actor: scope,
        action: "customer.complaint_made",
        entity: "data_complaint",
        entityId: row.id,
        meta: { complaintId: row.id },
        ip: input.ip,
      });
      return row;
    });
  } catch (err) {
    // Two at once past the limit: the guard's per-user lock lets one through and refuses the other [25].
    if (pgError(err).code === PG.CHECK_VIOLATION && /too many unresolved/.test(dbMessage(err))) {
      throw new AppError("CONFLICT", COMPLAINT_MESSAGES.tooMany);
    }
    throw err;
  }
  // After the commit: support logs it the same working day (design check [19]); the id only.
  opsAlert("complaint.received", { complaintId: made.id });
  return made;
}

/** The signed-in customer's own complaints, newest first (no text). */
export function listMyComplaints(scope: CustomerScope): Promise<OwnComplaint[]> {
  return listOwnComplaintRows(scope);
}

/** Open and acknowledged complaints for the requests page, earliest due first; audited, never the text [23]. */
// admin-scope: an audited read of the complaints the admin roles may already see (RLS)
export async function listComplaintsForAdmin(
  scope: AdminScope,
): Promise<{ items: UnresolvedComplaintItem[]; capped: boolean }> {
  requireRole(scope, COMPLAINT_HANDLERS);
  return adminRead(
    scope,
    { entity: "data_complaint", reason: "customers.complaints" },
    async (tx) => {
      const rows = await listUnresolvedComplaints(scope, tx, UNRESOLVED_COMPLAINTS_MAX + 1);
      return {
        items: rows.slice(0, UNRESOLVED_COMPLAINTS_MAX),
        capped: rows.length > UNRESOLVED_COMPLAINTS_MAX,
      };
    },
  );
}

/** One complaint with its text, audited; not found, invisible and the wrong role all read as NOT_FOUND [27]. */
// admin-scope: an audited read of one complaint the admin roles may already see (RLS)
export async function readComplaintForAdmin(
  scope: AdminScope,
  id: string,
): Promise<ComplaintDetail> {
  if (!(COMPLAINT_HANDLERS as readonly string[]).includes(scope.role)) {
    throw new AppError("NOT_FOUND");
  }
  const row = await adminRead(
    scope,
    { entity: "data_complaint", entityId: id, reason: "customers.complaint" },
    (tx) => readComplaintRow(scope, tx, id),
  );
  if (!row) throw new AppError("NOT_FOUND");
  return row;
}

export const COMPLAINT_ADMIN_MESSAGES = {
  moved: "This complaint has already moved on. The page now shows where it is.",
  own: "You can't handle a complaint you made yourself. Please ask another admin.",
} as const;

/**
 * Moves a complaint forward: acknowledged (the written acknowledgement was sent) or closed (closing an open one
 * acknowledges it too; the guard stamps both). Audited with the id only.
 */
// admin-scope: an audited update of one complaint; the RLS policy and the guard re-check the role and the owner
export async function progressComplaint(
  scope: AdminScope,
  input: { id: string; to: "acknowledged" | "closed"; ip: string },
): Promise<{ id: string; status: "acknowledged" | "closed" }> {
  requireRole(scope, COMPLAINT_HANDLERS);
  try {
    return await transaction(scope, async (tx) => {
      const moved = await progressComplaintRow(scope, tx, input.id, input.to);
      if (!moved) {
        const row = await readComplaintRow(scope, tx, input.id);
        if (!row) throw new AppError("NOT_FOUND");
        if (row.userId === scope.userId)
          throw new AppError("FORBIDDEN", COMPLAINT_ADMIN_MESSAGES.own);
        throw new AppError("CONFLICT", COMPLAINT_ADMIN_MESSAGES.moved);
      }
      await audit(tx, {
        actor: scope,
        action:
          input.to === "acknowledged" ? "admin.complaint_acknowledged" : "admin.complaint_closed",
        entity: "data_complaint",
        entityId: moved.id,
        meta: { complaintId: moved.id },
        ip: input.ip,
      });
      return { id: moved.id, status: input.to };
    });
  } catch (err) {
    if (
      pgError(err).code === PG.INSUFFICIENT_PRIVILEGE &&
      /only an admin owner or support/.test(dbMessage(err))
    ) {
      throw new AppError("FORBIDDEN", COMPLAINT_ADMIN_MESSAGES.own);
    }
    throw err;
  }
}

/** How many due complaints one sweep reports (the alert names the count and the earliest ids). */
const SWEEP_BATCH = 50;

/**
 * Daily sweep (`complaints-due`): one `complaint.ack_due` alert listing the open complaints whose acknowledgement is
 * due within 7 days or overdue (design check [19]). Nothing changes in the database.
 */
export async function sweepComplaintsDue(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ due: number }> {
  // The alert starts 7 days before the due date (complaintAlertFrom): due by now + 7 days.
  const horizon = new Date(now.getTime() + COMPLAINT.alertDaysBefore * 86_400_000);
  const rows = await openComplaintsDueBy(scope, horizon, SWEEP_BATCH);
  if (rows.length > 0) {
    opsAlert("complaint.ack_due", {
      count: rows.length,
      overdue: rows.filter((r) => r.ackDueAt.getTime() < now.getTime()).length,
      complaintIds: rows.slice(0, 10).map((r) => r.id),
    });
  }
  return { due: rows.length };
}
