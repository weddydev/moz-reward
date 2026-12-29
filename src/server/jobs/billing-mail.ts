import "server-only";
import { inviteUrl } from "@/lib/staff-invite";
import type { AdminRole } from "@/server/authz/policies";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import type { EmailProps } from "@/server/emails/registry";
import { type SendDeps, sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readApplication } from "@/server/repos/application-reviews";
import { readInvoiceForMail } from "@/server/repos/invoices";
import {
  OWNER_INVITE_SENDS_MAX,
  readOwnerInviteForMail,
  readOwnerInvitePlan,
  reissueOwnerInvite,
} from "@/server/repos/owner-invites";
import { opsAlert } from "@/server/security/alert";
import { newInviteToken } from "@/server/security/invite-token";
import { audit } from "@/server/services/audit";

/*
 * The P2-09 mails (PRODUCT §15–16; design docs/phases/P2-09-design.md). Kept out of services/applications.ts on
 * purpose: the worker imports this, and the activation service reaches the identity layer (step-up), which the
 * worker bundle must not load.
 */

/** The first word of the applicant's name ("Hi Ada,"); the template's own bounds apply. */
export const firstNameOf = (ownerName: string | null | undefined): string =>
  ownerName?.trim().split(/\s+/)[0] || "there";

const adminWith = (scope: TenantScope, roles: readonly AdminRole[]): boolean =>
  scope.kind === "admin" && roles.includes(scope.role);

/** The props callback found the invite closed (or not this admin's to re-send) in its own transaction. */
class InviteNotReissued extends Error {
  constructor() {
    super("owner invite not re-issued");
    this.name = "InviteNotReissued";
  }
}

/**
 * Job `email:shop-activated` (tenant: the activating admin owner/finance, or the admin owner/support who re-sent the
 * invite from the application page, M5): the owner invite link. The activation stored only a token hash, so the job
 * mints a fresh token when it sends (as the queued staff invite, P2-11), under `staff_invites_admin_reissue` (finance
 * may re-send only an invite it issued; DECISIONS 3 Dec "P2-09 build"), and audits it. The mail says the owner account is set up from this link (M4). An accepted or revoked invite, or one
 * this admin may no longer re-send, sends nothing; over the day's budget, the job parks to the next UK day.
 */
export async function sendShopActivated(
  scope: TenantScope,
  inviteId: string,
  deps: SendDeps = {},
): Promise<"sent" | "skipped"> {
  if (scope.kind !== "admin" || !adminWith(scope, ["owner", "finance", "support"])) {
    log().warn(
      { inviteId, scope: scope.kind },
      "activation mail skipped: producer is not an activator or re-sender",
    );
    return "skipped";
  }
  const invite = await readOwnerInviteForMail(scope, inviteId);
  if (!invite?.open) {
    log().info({ inviteId }, "activation mail skipped: invite gone or no longer open");
    return "skipped";
  }
  if (invite.sendCount >= OWNER_INVITE_SENDS_MAX) {
    // Also a retry after the last allowed send failed at the provider: the owner may have no working link, so tell us.
    opsAlert("notifications.undelivered", {
      job: "shop-activated",
      inviteId,
      shopId: invite.shopId,
    });
    return "skipped";
  }
  // C-136: the plan through the narrow definer (support can't read `plans`); no plan, no mail, never a guess.
  const plan = await readOwnerInvitePlan(scope, inviteId);
  if (!plan) {
    log().warn(
      { inviteId, shopId: invite.shopId },
      "activation mail skipped: no plan for the shop",
    );
    return "skipped";
  }
  try {
    await sendTemplateFromJob(
      "shop-activated",
      invite.email,
      async (): Promise<EmailProps<"shop-activated">> => {
        const { token, hash } = newInviteToken();
        // admin-scope: an audited re-send of the one owner invite this job was queued for.
        await transaction(scope, async (tx) => {
          const rotated = await reissueOwnerInvite(scope, tx, inviteId, hash);
          if (!rotated) throw new InviteNotReissued();
          await audit(tx, {
            actor: scope,
            action: "shop.owner_invite_sent",
            entity: "staff_invite",
            entityId: rotated.id,
            meta: { shopId: invite.shopId, sendCount: rotated.sendCount },
          });
        });
        return {
          firstName: firstNameOf(invite.ownerName),
          shopName: invite.shopName,
          url: inviteUrl(env().APP_URL, token),
          plan: plan.plan,
          expiresOn: plan.expiresOn,
          shopCode: invite.shopCode,
        };
      },
      deps,
    );
  } catch (err) {
    if (err instanceof InviteNotReissued) {
      log().info(
        { inviteId, shopId: invite.shopId },
        "activation mail skipped: invite not re-issuable",
      );
      return "skipped";
    }
    throw err;
  }
  return "sent";
}

/**
 * Job `email:application-rejected` (tenant, the rejecting admin owner/support): the applicant's mail with the
 * admin's reason, read from the application row under that admin's scope. A row that isn't rejected (or can't be
 * seen) sends nothing.
 */
export async function sendApplicationRejected(
  scope: TenantScope,
  applicationId: string,
  deps: SendDeps = {},
): Promise<"sent" | "skipped"> {
  if (scope.kind !== "admin" || !adminWith(scope, ["owner", "support"])) {
    log().warn(
      { applicationId, scope: scope.kind },
      "rejection mail skipped: producer is not a rejector",
    );
    return "skipped";
  }
  // admin-scope: the rejection mail job reads the one application its producer rejected, not a listing.
  const app = await transaction(scope, (tx) => readApplication(scope, tx, applicationId));
  if (app?.status !== "rejected" || !app.rejectionReason) {
    log().info({ applicationId }, "rejection mail skipped: not a rejected application");
    return "skipped";
  }
  await sendTemplateFromJob(
    "application-rejected",
    app.email,
    {
      firstName: firstNameOf(app.payload.ownerName),
      businessName: app.businessName,
      reason: app.rejectionReason,
    },
    deps,
  );
  return "sent";
}

/** Where the invoice mail's link points: the shop owner's download route (sign-in first; M4). */
export const invoiceMailUrl = (appUrl: string, shopId: string, invoiceId: string): string =>
  new URL(`/api/shops/${shopId}/invoices/${invoiceId}`, appUrl).toString();

/**
 * Job `email:invoice-issued` (`-intl` when not in pounds; system): written by the invoice's PDF job in the transaction that claimed the invoice's one
 * mail (`emailed_at`), so it runs at most once per invoice. Sent to the billing email the invoice snapshotted.
 */
export async function sendInvoiceIssued(
  invoiceId: string,
  deps: SendDeps = {},
): Promise<"sent" | "skipped"> {
  const scope = systemScope("email:invoice-issued: the invoice mail to the shop's billing email");
  const inv = await readInvoiceForMail(scope, invoiceId);
  if (!inv) {
    log().info({ invoiceId }, "invoice mail skipped: invoice gone");
    return "skipped";
  }
  await sendTemplateFromJob(
    "invoice-issued",
    inv.billingEmail,
    {
      shopName: inv.shopName,
      invoiceNumber: inv.number,
      amountPence: inv.totalPence,
      currency: inv.currency,
      issuedOn: inv.issuedOn,
      url: invoiceMailUrl(env().APP_URL, inv.shopId, invoiceId),
    },
    deps,
  );
  return "sent";
}
