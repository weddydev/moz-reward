/**
 * P2-09 test helpers (shared by the activation, job and download tests): admins, pending applications, an
 * activation input, the activation with its stand-in TOTP grant, and the supplier's invoice details.
 */
import { sql } from "drizzle-orm";
import { addMonthsClamped, type ActivationInput } from "@/lib/billing";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { currencyOf } from "@/lib/money";
import { londonDate } from "@/lib/time";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { activateApplication } from "@/server/services/application-activation";
import { resendOwnerInvite } from "@/server/services/applications";
import { saveInvoiceSettings } from "@/server/services/billing";
import { makeAdmin, makeUser } from "../fixtures/factories";

export const IP = "local";
export const today = (): string => londonDate(new Date());

export async function admin(role: AdminRole, email?: string): Promise<AdminScope> {
  const user = await makeUser({ password: null, ...(email ? { email } : {}) });
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

let appSeq = 0;
export async function makeApplication(
  over: {
    email?: string;
    businessName?: string;
    /** DI-01: the applications.country column (default the UK, as every row before DI-01). */
    country?: "GB" | "SA" | "IN" | "PK";
    /** DI-01: extra payload keys (e.g. a hand-written `country` that must have no effect). */
    payload?: Record<string, unknown>;
  } = {},
): Promise<{ id: string; email: string }> {
  const id = newId();
  appSeq += 1;
  const email = over.email ?? `applicant-${id.slice(-10)}@example.com`;
  const businessName = over.businessName ?? `Corner Café ${String(appSeq)}`;
  const payload = {
    businessName,
    tradingName: null,
    category: "cafe",
    ownerName: "Ada Lovelace",
    email,
    phone: "+447700900123",
    addressLine1: "1 High Street",
    addressLine2: null,
    town: "Camden",
    postcode: "NW1 7JR",
    pin: { lng: -0.1426, lat: 51.539 },
    googleBusinessLink: null,
    companiesHouseNumber: null,
    plan: "monthly",
    ...over.payload,
  };
  await db().execute(sql`
    INSERT INTO applications (id, country, email, business_name, plan, payload, submission_id, terms_accepted_at)
    VALUES (${id}, ${over.country ?? "GB"}, ${email}, ${businessName}, 'monthly', ${JSON.stringify(payload)}::jsonb, ${newId()}, now())`);
  return { id, email };
}

let tagSeq = 0;
/** A fresh 7-byte tag UID per call. */
export function tagUid(): string {
  tagSeq += 1;
  return `04${tagSeq.toString(16).toUpperCase().padStart(12, "0")}`;
}

export function activation(
  applicationId: string,
  over: Partial<ActivationInput> = {},
): ActivationInput {
  return {
    applicationId,
    plan: "monthly",
    startsOn: today(),
    expiresOn: addMonthsClamped(today(), 1),
    payment: { amountPence: 1900, method: "bank_transfer", reference: "MOZ JOIN", paidOn: today() },
    template: "cafe",
    tagUid: tagUid(),
    ...over,
  };
}

/** The same for an application abroad: the form shows, and sends, that country's currency (IC-5). */
export function activationIn(country: CountryCode, applicationId: string): ActivationInput {
  const input = activation(applicationId);
  return { ...input, payment: { ...input.payment, shownCurrency: currencyOf(country) } };
}

/** Stands in for the admin typing a TOTP code (the step-up grant the code would have stored). */
export async function activate(
  scope: AdminScope,
  input: ActivationInput,
  opts: { grant?: boolean; sessionId?: string; now?: Date } = {},
) {
  const sessionId = opts.sessionId ?? `sess-${newId()}`;
  if (opts.grant !== false) {
    await storeStepUpGrant({
      sessionId,
      userId: scope.userId,
      applicationId: input.applicationId,
      purpose: "shop-activate",
    });
  }
  return activateApplication(scope, { ...input, sessionId, ip: IP }, opts.now);
}

/** Re-sends an owner invite as `scope`, with the step-up it needs already given (P5-14). */
export async function resendInviteAs(scope: AdminScope, applicationId: string) {
  const sessionId = `sess-${newId()}`;
  await storeStepUpGrant({
    sessionId,
    userId: scope.userId,
    applicationId,
    purpose: "owner-invite",
  });
  return resendOwnerInvite(scope, { applicationId, sessionId, ip: IP });
}

export const SETTINGS = {
  supplierName: "Moz Rewards Ltd",
  supplierAddress: "2 Market Street, London, E1 6AN",
  companyNumber: "12345678",
  vatRegistered: false,
  vatNumber: null,
  vatRateBps: null,
} as const;

export async function setSettings(over: Partial<typeof SETTINGS> | Record<string, unknown> = {}) {
  const owner = await admin("owner");
  await saveInvoiceSettings(owner, { ...SETTINGS, ...over }, IP);
}
