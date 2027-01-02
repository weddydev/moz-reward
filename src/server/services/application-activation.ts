import "server-only";
import {
  ACTIVATION_INPUT,
  type ActivationInput,
  activationDatesProblem,
  paidOnProblem,
  planDescription,
  shopSlug,
  shownCurrencyProblem,
} from "@/lib/billing";
import type { ShopId } from "@/lib/brand";
import { type CountryCode, countryName } from "@/lib/countries";
import { newId } from "@/lib/id";
import { templateRules } from "@/lib/loyalty/programme";
import { currencyOf } from "@/lib/money";
import { londonDate } from "@/lib/time";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { shopCountries } from "@/server/demo-mode";
import { AppError, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import {
  approvePendingApplication,
  emailIsAdmin,
  readApplication,
} from "@/server/repos/application-reviews";
import { insertPayment, insertPlan } from "@/server/repos/billing";
import { invoicePdfJob } from "@/server/repos/invoices";
import { insertFirstProgramme } from "@/server/repos/loyalty";
import { normaliseTagUid, registerNfcTag } from "@/server/repos/nfc-tags";
import {
  insertOwnerInvite,
  OWNER_INVITE_SENDS_MAX,
  readOpenOwnerInvite,
} from "@/server/repos/owner-invites";
import { setShopTaxNumber } from "@/server/repos/shop-tax-numbers";
import { createShop } from "@/server/repos/shops";
import { newInviteToken } from "@/server/security/invite-token";
import { APPLICATION_MESSAGES, field, requireRole } from "./applications";
import { audit } from "./audit";
import { issueInvoice, readSettingsOrThrow } from "./billing";
import { invalidateShopLanding } from "./shop-landing";
import { assertTaxNumberAllowed, auditTaxNumber } from "./shop-tax-number";

/**
 * Activating a shop application (P2-09, PRODUCT §15–16): one transaction under the admin scope, in the design's
 * order (see `applications.ts` for the roles and the whole flow). Admin owner/finance only: it records a payment.
 * What needs a step-up lives here, never in `applications.ts`: the worker loads that one, and `auth/step-up` would
 * bring argon2 into its bundle (KI-352).
 */

const ACTIVATORS: readonly AdminRole[] = ["owner", "finance"];
/** M5: the admin owner/support re-send an activated shop's owner invite while it has no active owner. */
const INVITE_RESENDERS: readonly AdminRole[] = ["owner", "support"];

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
  now: Date = new Date(),
  /** IC-1: the countries this request may approve a shop in (the action passes the request's); default from env. */
  countries: readonly CountryCode[] = shopCountries(),
): Promise<ActivationResult> {
  requireRole(scope, ACTIVATORS);
  const { sessionId, ip, ...rest } = raw;
  const parsed = ACTIVATION_INPUT.safeParse(rest);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;

  // Checked before any write; the database repeats the money rules (payments_guard, plans CHECKs).
  const today = londonDate(now);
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
      // IC-1: no new shop in a country that is switched off, whenever its application came in.
      if (!countries.includes(approved.country)) {
        throw new AppError("VALIDATION", APPLICATION_MESSAGES.countryOff(approved.country));
      }
      const currency = currencyOf(approved.country);
      const shownProblem = shownCurrencyProblem(input.payment.shownCurrency, currency);
      if (shownProblem) throw new AppError("VALIDATION", shownProblem);
      const { taxNumber } = input;
      if (taxNumber) assertTaxNumberAllowed(approved.country);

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
          country: approved.country,
          location: p.pin ?? null,
          status: "active",
        },
        { tx, slugFor: (code) => shopSlug(p.tradingName ?? p.businessName, code) },
      );

      if (taxNumber) {
        await setShopTaxNumber(scope, tx, { shopId, taxNumber });
        await auditTaxNumber(tx, scope, { shopId, set: true, ip });
      }

      // 3–5. NFC tag, loyalty programme v1, plan.
      const tag = await registerNfcTag(scope, { shopId, tagUid }, tx);
      await insertFirstProgramme(scope, tx, {
        shopId,
        // DI-03: "£15 off your bill" reads in the shop's own currency.
        rules: templateRules(input.template, currency),
      });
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
        currency,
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
        currency,
        totalPence: input.payment.amountPence,
        settings,
        customer: {
          legalName: p.businessName,
          address: joinAddress([
            p.addressLine1,
            p.addressLine2,
            p.town,
            p.postcode,
            approved.country === "GB" ? null : countryName(approved.country),
          ]),
          ...(taxNumber ? { taxNumber } : {}),
        },
        billingEmail: email,
      });

      // 9. Outbox: the invoice PDF (then its mail) and the activation mail with the invite link.
      await writeOutbox(scope, tx, "pdf", invoicePdfJob(invoice.currency), {
        invoiceId: invoice.id,
      });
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
          currency,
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
          currency,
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
