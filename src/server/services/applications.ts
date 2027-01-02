import "server-only";
import { NOTE_MAX, REJECTION_REASON } from "@/lib/billing";
import { type CountryCode, countryInText } from "@/lib/countries";
import { newId } from "@/lib/id";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  type ActivatedShop,
  type ApplicationCursor,
  type ApplicationDetail,
  type ApplicationListItem,
  type ApplicationNote,
  type ApplicationStatus,
  countApplications,
  insertApplicationNote,
  listApplicationNotes,
  listApplications,
  readActivatedShop,
  readApplication,
  rejectPendingApplication,
} from "@/server/repos/application-reviews";
import {
  type OpenOwnerInvite,
  OWNER_INVITE_SENDS_MAX,
  readOpenOwnerInvite,
} from "@/server/repos/owner-invites";
import { audit } from "./audit";

/**
 * Shop applications decided by the platform team (P2-09, PRODUCT §15–16). Design: docs/phases/P2-09-design.md as
 * amended by DECISIONS 2 Dec "P2-09 design" and 3 Dec "P2-09 build".
 *
 * Roles: owner/support/finance read and add notes (moderators never: applications hold PII); owner/support reject;
 * owner/finance activate (it records a payment). The role checks here say so plainly; RLS (0053) is the second
 * wall, and binds every activation insert to the application this admin approved in this transaction (H1).
 *
 * Activation is one transaction under the admin scope, in the design's order: approve and name the shop (row lock:
 * a second or concurrent activation finds nothing pending) → shop → NFC tag → loyalty programme v1 → plan →
 * payment → owner invite (token hash only) → invoice (counter taken last, right before the insert) → outbox
 * (invoice PDF, activation mail) → audit → the TOTP step-up used up last. Any failure keeps nothing: no rows, no
 * outbox rows, so no emails, and the invoice number goes back to the counter (gap-free).
 */

export const APPLICATION_MESSAGES = {
  handled: "This application has already been handled.",
  /** IC-1: the application's country is switched off (SHOP_COUNTRIES). */
  countryOff: (code: CountryCode): string => `Shops in ${countryInText(code)} are switched off.`,
  adminEmail:
    "This email belongs to a member of the Moz Rewards team. Ask the applicant for another email address.",
  tagTaken: "That NFC tag is already registered to a shop. Use a new tag.",
  notTag: "That isn't an NFC tag ID.",
  stepUp: "Please confirm it's you with your authenticator app first.",
  reasonLength: `Give a reason of ${String(REJECTION_REASON.min)} to ${String(REJECTION_REASON.max)} characters.`,
  noteEmpty: "Write a note first.",
  noteLength: `Notes can be up to ${String(NOTE_MAX)} characters.`,
  noOpenInvite:
    "There's no open owner invite to re-send: the owner has already joined, or the invite was closed.",
  inviteSendsUsed:
    "This invite has already been sent 50 times, the most allowed, so it wasn't sent again. Ask the owner to check their inbox and spam folder, or ask the developers for a new invite.",
} as const;

const READERS: readonly AdminRole[] = ["owner", "support", "finance"];
const REJECTORS: readonly AdminRole[] = ["owner", "support"];
/** M5: the admin owner/support re-send an activated shop's owner invite while it has no active owner. */
const INVITE_RESENDERS: readonly AdminRole[] = ["owner", "support"];

export function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

export const field = (name: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [name]: [message] });

// ── Reads (M6: every read that returns applications is on record) ─────────────────────────────────────────────

export const APPLICATIONS_PAGE_SIZE = 25;

export type ApplicationsPage = {
  items: ApplicationListItem[];
  counts: Record<ApplicationStatus, number>;
  /** The cursor of the next page, or null on the last one. */
  next: ApplicationCursor | null;
};

export async function listApplicationsPage(
  scope: AdminScope,
  q: { status: ApplicationStatus; after: ApplicationCursor | null },
): Promise<ApplicationsPage> {
  requireRole(scope, READERS);
  return adminRead(
    scope,
    { entity: "application", reason: `applications.list:${q.status}` },
    async (tx) => {
      const rows = await listApplications(scope, tx, {
        status: q.status,
        after: q.after,
        limit: APPLICATIONS_PAGE_SIZE + 1,
      });
      const counts = await countApplications(scope, tx);
      const items = rows.slice(0, APPLICATIONS_PAGE_SIZE);
      const last = items.at(-1);
      return {
        items,
        counts,
        next:
          rows.length > APPLICATIONS_PAGE_SIZE && last ? { at: last.cursorAt, id: last.id } : null,
      };
    },
  );
}

export type ApplicationDetailPage = {
  application: ApplicationDetail;
  notes: ApplicationNote[];
  /** The shop an approved application became (its plan only for owner/finance), else null. */
  shop: ActivatedShop | null;
  /** That shop's open owner invite while it has no active owner (M5: owner/support may re-send it), else null. */
  ownerInvite: OpenOwnerInvite | null;
};

/** One application with its notes; each view writes an `admin.read` row (M6). */
export async function readApplicationDetail(
  scope: AdminScope,
  applicationId: string,
): Promise<ApplicationDetailPage> {
  requireRole(scope, READERS);
  const page = await adminRead(
    scope,
    { entity: "application", entityId: applicationId, reason: "applications.detail" },
    async (tx) => {
      const application = await readApplication(scope, tx, applicationId);
      if (!application) return null;
      const notes = await listApplicationNotes(scope, tx, applicationId);
      const activated = application.status === "approved" && application.shopId;
      const shop = activated ? await readActivatedShop(scope, tx, activated) : null;
      const ownerInvite = activated ? await readOpenOwnerInvite(scope, tx, activated) : null;
      return { application, notes, shop, ownerInvite };
    },
  );
  if (!page) throw new AppError("NOT_FOUND");
  return page;
}

// ── Notes ──────────────────────────────────────────────────────────────────────────────────────────────────────

// admin-scope: an audited write of one note on one application (no shop rows read).
export async function addApplicationNote(
  scope: AdminScope,
  input: { applicationId: string; body: string; ip: string },
): Promise<{ noteId: string }> {
  requireRole(scope, READERS);
  const body = input.body.trim();
  if (!body) throw field("body", APPLICATION_MESSAGES.noteEmpty);
  if (body.length > NOTE_MAX) throw field("body", APPLICATION_MESSAGES.noteLength);
  const noteId = newId();
  await transaction(scope, async (tx) => {
    if (!(await readApplication(scope, tx, input.applicationId))) throw new AppError("NOT_FOUND");
    await insertApplicationNote(scope, tx, {
      id: noteId,
      applicationId: input.applicationId,
      body,
    });
    await audit(tx, {
      actor: scope,
      action: "application.note",
      entity: "application",
      entityId: input.applicationId,
      meta: { noteId, length: body.length },
      ip: input.ip,
    });
  });
  return { noteId };
}

// ── Reject ─────────────────────────────────────────────────────────────────────────────────────────────────────

// admin-scope: an audited decision on one application (no shop rows read).
export async function rejectApplication(
  scope: AdminScope,
  input: { applicationId: string; reason: string; ip: string },
): Promise<{ rejected: true }> {
  requireRole(scope, REJECTORS);
  const reason = input.reason.trim();
  if (reason.length < REJECTION_REASON.min || reason.length > REJECTION_REASON.max) {
    throw field("reason", APPLICATION_MESSAGES.reasonLength);
  }
  await transaction(scope, async (tx) => {
    const done = await rejectPendingApplication(scope, tx, { id: input.applicationId, reason });
    if (!done) {
      if (!(await readApplication(scope, tx, input.applicationId))) throw new AppError("NOT_FOUND");
      throw new AppError("CONFLICT", APPLICATION_MESSAGES.handled);
    }
    await writeOutbox(scope, tx, "email", "application-rejected", {
      applicationId: input.applicationId,
    });
    // The reason is free text the applicant will read: it stays on the application, not in the audit row.
    await audit(tx, {
      actor: scope,
      action: "application.reject",
      entity: "application",
      entityId: input.applicationId,
      meta: { reasonLength: reason.length },
      ip: input.ip,
    });
  });
  return { rejected: true };
}

// ── Re-send the owner invite (M5) ──────────────────────────────────────────────────────────────────────────────

/**
 * Queues the activation mail again for an activated shop whose owner hasn't joined yet (M5): the
 * `email:shop-activated` job runs as this admin and mints a fresh token under `staff_invites_admin_reissue` (the
 * old link stops working, the 7 days start again). Nothing to re-send (accepted, revoked, or the shop already has
 * an active owner) is a CONFLICT with a plain message. The fresh link grants the owner role again, so it needs the
 * admin's step-up (P5-14), as the activation and the shop's own re-send do.
 */
// admin-scope: an audited re-send of the one owner invite of the shop this application became.
export async function resendOwnerInvite(
  scope: AdminScope,
  input: { applicationId: string; sessionId: string | undefined; ip: string },
): Promise<{ queued: true }> {
  requireRole(scope, INVITE_RESENDERS);
  const { sessionId } = input;
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  await transaction(scope, async (tx) => {
    const application = await readApplication(scope, tx, input.applicationId);
    if (!application) throw new AppError("NOT_FOUND");
    const shopId = application.status === "approved" ? application.shopId : null;
    const invite = shopId ? await readOpenOwnerInvite(scope, tx, shopId) : null;
    if (!shopId || !invite) throw new AppError("CONFLICT", APPLICATION_MESSAGES.noOpenInvite);
    if (invite.sendCount >= OWNER_INVITE_SENDS_MAX) {
      throw new AppError("CONFLICT", APPLICATION_MESSAGES.inviteSendsUsed);
    }
    await writeOutbox(scope, tx, "email", "shop-activated", { inviteId: invite.id });
    await audit(tx, {
      actor: scope,
      action: "shop.owner_invite_resend",
      entity: "staff_invite",
      entityId: invite.id,
      meta: { applicationId: input.applicationId, shopId },
      ip: input.ip,
    });
    // Used up last: no grant, nothing kept.
    const granted = await consumeStepUp({
      sessionId,
      userId: scope.userId,
      applicationId: input.applicationId,
      purpose: "owner-invite",
    });
    if (!granted) throw new AppError("MFA_REQUIRED", APPLICATION_MESSAGES.stepUp);
  });
  return { queued: true };
}
