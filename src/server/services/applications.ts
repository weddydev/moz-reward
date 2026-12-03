import "server-only";
import {
  ACTIVATION_INPUT,
  type ActivationInput,
  activationDatesProblem,
  NOTE_MAX,
  paidOnProblem,
  planDescription,
  REJECTION_REASON,
  shopSlug,
} from "@/lib/billing";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { TEMPLATES } from "@/lib/loyalty/programme";
import { londonDate } from "@/lib/time";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  type ActivatedShop,
  type ApplicationCursor,
  type ApplicationDetail,
  type ApplicationListItem,
  type ApplicationNote,
  type ApplicationStatus,
  approvePendingApplication,
  countApplications,
  emailIsAdmin,
  insertApplicationNote,
  listApplicationNotes,
  listApplications,
  readActivatedShop,
  readApplication,
  rejectPendingApplication,
} from "@/server/repos/application-reviews";
import { insertPayment, insertPlan } from "@/server/repos/billing";
import { insertFirstProgramme } from "@/server/repos/loyalty";
import { normaliseTagUid, registerNfcTag } from "@/server/repos/nfc-tags";
import {
  insertOwnerInvite,
  type OpenOwnerInvite,
  readOpenOwnerInvite,
} from "@/server/repos/owner-invites";
import { createShop } from "@/server/repos/shops";
import { newInviteToken } from "@/server/security/invite-token";
import { audit } from "./audit";
import { issueInvoice, readSettingsOrThrow } from "./billing";
import { invalidateShopLanding } from "./shop-landing";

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
} as const;

const READERS: readonly AdminRole[] = ["owner", "support", "finance"];
const ACTIVATORS: readonly AdminRole[] = ["owner", "finance"];
const REJECTORS: readonly AdminRole[] = ["owner", "support"];
/** M5: the admin owner/support re-send an activated shop's owner invite while it has no active owner. */
const INVITE_RESENDERS: readonly AdminRole[] = ["owner", "support"];

function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

const field = (name: string, message: string): AppError =>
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
 * an active owner) is a CONFLICT with a plain message.
 */
// admin-scope: an audited re-send of the one owner invite of the shop this application became.
export async function resendOwnerInvite(
  scope: AdminScope,
  input: { applicationId: string; ip: string },
): Promise<{ queued: true }> {
  requireRole(scope, INVITE_RESENDERS);
  await transaction(scope, async (tx) => {
    const application = await readApplication(scope, tx, input.applicationId);
    if (!application) throw new AppError("NOT_FOUND");
    const shopId = application.status === "approved" ? application.shopId : null;
    const invite = shopId ? await readOpenOwnerInvite(scope, tx, shopId) : null;
    if (!shopId || !invite) throw new AppError("CONFLICT", APPLICATION_MESSAGES.noOpenInvite);
    await writeOutbox(scope, tx, "email", "shop-activated", { inviteId: invite.id });
    await audit(tx, {
      actor: scope,
      action: "shop.owner_invite_resend",
      entity: "staff_invite",
      entityId: invite.id,
      meta: { applicationId: input.applicationId, shopId },
      ip: input.ip,
    });
  });
  return { queued: true };
}

// ── Activate ───────────────────────────────────────────────────────────────────────────────────────────────────

export type ActivationResult = {
  shopId: ShopId;
  shopCode: string;
  inviteId: string;
  invoiceId: string;
  invoiceNumber: string;
};

const joinAddress = (parts: (string | null)[]): string =>
  parts.filter((p): p is string => Boolean(p && p.trim())).join(", ");

// admin-scope: an audited activation creating one new shop (H1: every insert bound to this application).
export async function activateApplication(
  scope: AdminScope,
  raw: ActivationInput & { sessionId: string | undefined; ip: string },
): Promise<ActivationResult> {
  requireRole(scope, ACTIVATORS);
  const { sessionId, ip, ...rest } = raw;
  const parsed = ACTIVATION_INPUT.safeParse(rest);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;

  // Checked before any write; the database repeats the money rules (payments_guard, plans CHECKs).
  const today = londonDate(new Date());
  const datesProblem = activationDatesProblem(input.plan, input.startsOn, input.expiresOn, today);
  if (datesProblem) throw field("expiresOn", datesProblem);
  const paidProblem = paidOnProblem(input.payment.paidOn, today);
  if (paidProblem) throw field("paidOn", paidProblem);
  const tagUid = normaliseTagUid(input.tagUid);
  if (!tagUid) throw field("tagUid", APPLICATION_MESSAGES.notTag);
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");

  const shopId = newId() as ShopId;
  const { hash } = newInviteToken();
  let result: ActivationResult;
  try {
    result = await transaction(scope, async (tx) => {
      const settings = await readSettingsOrThrow(scope, tx);

      // 1. Approve and name the shop (row lock; a second or concurrent activation finds nothing pending).
      const approved = await approvePendingApplication(scope, tx, {
        id: input.applicationId,
        shopId,
      });
      if (!approved) {
        if (!(await readApplication(scope, tx, input.applicationId)))
          throw new AppError("NOT_FOUND");
        throw new AppError("CONFLICT", APPLICATION_MESSAGES.handled);
      }
      const email = approved.email;
      if (await emailIsAdmin(scope, tx, email)) {
        throw new AppError("VALIDATION", APPLICATION_MESSAGES.adminEmail);
      }
      const p = approved.payload;

      // 2. The shop, live from today. The applicant's own phone is not the shop's public number (the owner sets
      //    that in Settings; DECISIONS 3 Dec "P2-09 build").
      const shop = await createShop(
        scope,
        {
          id: shopId,
          slug: "",
          name: p.businessName,
          tradingName: p.tradingName,
          category: p.category,
          addressLine1: p.addressLine1,
          addressLine2: p.addressLine2,
          town: p.town,
          postcode: p.postcode,
          location: p.pin ?? null,
          status: "active",
        },
        { tx, slugFor: (code) => shopSlug(p.tradingName ?? p.businessName, code) },
      );

      // 3–5. NFC tag, loyalty programme v1, plan.
      const tag = await registerNfcTag(scope, { shopId, tagUid }, tx);
      await insertFirstProgramme(scope, tx, { shopId, rules: TEMPLATES[input.template].rules });
      await insertPlan(scope, tx, {
        shopId,
        type: input.plan,
        startsOn: input.startsOn,
        expiresOn: input.plan === "lifetime" ? null : input.expiresOn,
      });

      // 6. The payment.
      const paymentId = newId();
      const periodEnd = input.plan === "lifetime" ? null : input.expiresOn;
      await insertPayment(scope, tx, {
        id: paymentId,
        shopId,
        kind: "activation",
        amountPence: input.payment.amountPence,
        method: input.payment.method,
        reference: input.payment.reference,
        paidOn: input.payment.paidOn,
        periodStart: input.startsOn,
        periodEnd,
      });

      // 7. The owner invite: the hash only; `email:shop-activated` mints the token it mails.
      const inviteId = newId();
      await insertOwnerInvite(scope, tx, { id: inviteId, shopId, email, tokenHash: hash });

      // 8. The invoice: the counter is taken last (same lock order as renewals).
      const invoice = await issueInvoice(scope, tx, {
        shopId,
        paymentId,
        supplyDate: input.payment.paidOn,
        description: planDescription(input.plan, input.startsOn, periodEnd),
        totalPence: input.payment.amountPence,
        settings,
        customer: {
          legalName: p.businessName,
          address: joinAddress([p.addressLine1, p.addressLine2, p.town, p.postcode]),
        },
        billingEmail: email,
      });

      // 9. Outbox: the invoice PDF (then its mail) and the activation mail with the invite link.
      await writeOutbox(scope, tx, "pdf", "invoice", { invoiceId: invoice.id });
      await writeOutbox(scope, tx, "email", "shop-activated", { inviteId });

      // 10. Audit: ids and amounts, no personal data.
      await audit(tx, {
        actor: scope,
        action: "application.activate",
        entity: "application",
        entityId: input.applicationId,
        meta: {
          shopId,
          plan: input.plan,
          startsOn: input.startsOn,
          expiresOn: periodEnd,
          template: input.template,
          tagId: tag.id,
          inviteId,
        },
        ip,
      });
      await audit(tx, {
        actor: scope,
        action: "payment.record",
        entity: "payment",
        entityId: paymentId,
        meta: {
          shopId,
          kind: "activation",
          amountPence: input.payment.amountPence,
          method: input.payment.method,
          paidOn: input.payment.paidOn,
        },
        ip,
      });
      await audit(tx, {
        actor: scope,
        action: "invoice.issue",
        entity: "invoice",
        entityId: invoice.id,
        meta: {
          shopId,
          number: invoice.number,
          totalPence: invoice.totalPence,
          vatPence: invoice.vatPence,
        },
        ip,
      });

      // 11. Granting the owner role needs the admin's fresh TOTP (Q1), used up last: no grant, nothing kept.
      const granted = await consumeStepUp({
        sessionId,
        userId: scope.userId,
        applicationId: input.applicationId,
        purpose: "shop-activate",
      });
      if (!granted) throw new AppError("MFA_REQUIRED", APPLICATION_MESSAGES.stepUp);

      return {
        shopId,
        shopCode: shop.shopCode,
        inviteId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.number,
      };
    });
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.UNIQUE_VIOLATION && constraint === "nfc_tags_tag_uid_uq") {
      throw field("tagUid", APPLICATION_MESSAGES.tagTaken);
    }
    throw err;
  }
  // The new shop's landing page: a lookup of its code before now may be cached as "not found" (60 s TTL).
  await invalidateShopLanding(result.shopCode);
  return result;
}
