import "server-only";
import { AGE_MESSAGES } from "@/lib/age";
import type { CountryCode } from "@/lib/countries";
import { isForeignNumber } from "@/lib/join-asks";
import { mobileRefusalMessage } from "@/lib/mobile-copy";
import type { CustomerScope, TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import { readOwnAgeState } from "@/server/repos/age";
import { ownAccountEmail, readOwnProfile, updateOwnProfileRow } from "@/server/repos/profiles";
import { audit } from "@/server/services/audit";
import { parseMobile, phoneForEdit } from "@/server/services/phone";

/*
 * Edit profile from Me (P5-01 step C, plan §4 [6]; PRODUCT §17). The customer changes their own name, mobile and
 * birthday (name and birthday cleaned by the action with the join flow's rules; the mobile is read here, DI-02: text
 * equal to the form's own prefill keeps the stored number without reading it again). The mobile is a recovery fact
 * (account recovery takes member ID + phone as proof), so changing it needs a sign-in in the last 15 minutes and
 * sends a security notice to the account's email. The audit row names the fields that changed, never a value.
 */

/** A phone change needs a sign-in this recent (the same window as deleting the account). */
export const PROFILE_FRESH_SIGN_IN_MIN = 15;

export const PROFILE_MESSAGES = {
  noProfile: "Join a shop first to set up your profile.",
  phoneReauth: `For your safety, please sign in again to change your mobile number (your last sign-in was over ${String(PROFILE_FRESH_SIGN_IN_MIN)} minutes ago).`,
} as const;

export type ProfileEdit = {
  fullName: string;
  /** As typed; the form starts from `phoneForEdit` of the stored number. */
  phone: string;
  birthday: { day: number; month: number } | null;
};

export type ProfileField = "name" | "phone" | "birthday";
export type ProfileSaved = { status: "saved" | "unchanged"; fields: ProfileField[] };

const sameBirthday = (a: ProfileEdit["birthday"], b: ProfileEdit["birthday"]): boolean =>
  a?.day === b?.day && a?.month === b?.month;

/** The number to store: the stored one while the field still holds its prefill, else what was typed (UK by default). */
function editedPhone(
  stored: string | null,
  typed: string,
  allowed: readonly CountryCode[],
): string {
  if (stored !== null && typed.trim() === phoneForEdit(stored)) return stored;
  const mobile = parseMobile(typed, { defaultCountry: "GB", allowed });
  if (!mobile.ok)
    throw new AppError("VALIDATION", undefined, {
      phone: [mobileRefusalMessage(mobile.reason, allowed)],
    });
  return mobile.e164;
}

export async function updateOwnProfile(
  scope: CustomerScope,
  edit: ProfileEdit,
  input: {
    sessionCreatedAt: Date | null;
    ip: string;
    /** DI-02: the countries whose mobiles this request may use; the action reads the switch (SHOP_COUNTRIES). */
    phoneCountries: readonly CountryCode[];
    now?: Date;
  },
): Promise<ProfileSaved> {
  const now = input.now ?? new Date();
  return transaction(scope, async (tx) => {
    const current = await readOwnProfile(scope, tx);
    if (!current) throw new AppError("NOT_FOUND", PROFILE_MESSAGES.noProfile);
    const phoneE164 = editedPhone(current.phoneE164, edit.phone, input.phoneCountries);
    const fields: ProfileField[] = [];
    if (current.fullName !== edit.fullName) fields.push("name");
    if (current.phoneE164 !== phoneE164) fields.push("phone");
    if (!sameBirthday(current.birthday, edit.birthday)) fields.push("birthday");
    if (fields.length === 0) return { status: "unchanged", fields };

    const phoneChanged = fields.includes("phone");
    if (phoneChanged) {
      // IC-4: a number from outside the UK is for people who confirmed they are 18 or over, as at joining.
      if (isForeignNumber(phoneE164) && !(await readOwnAgeState(scope, tx)).adult)
        throw new AppError("VALIDATION", undefined, { phone: [AGE_MESSAGES.numberNeedsAdult] });
      const fresh =
        input.sessionCreatedAt !== null &&
        now.getTime() - input.sessionCreatedAt.getTime() <= PROFILE_FRESH_SIGN_IN_MIN * 60_000;
      if (!fresh) throw new AppError("REAUTH_REQUIRED", PROFILE_MESSAGES.phoneReauth);
    }
    const saved = await updateOwnProfileRow(scope, tx, {
      fullName: edit.fullName,
      birthday: edit.birthday,
      ...(phoneChanged ? { phoneE164 } : {}),
    });
    if (!saved) throw new AppError("NOT_FOUND", PROFILE_MESSAGES.noProfile);
    await audit(tx, {
      actor: scope,
      action: "profile.updated",
      entity: "user",
      entityId: scope.userId,
      meta: { fields },
      ip: input.ip,
    });
    // The worker sends it as this customer, to their own address (no id or number in the payload).
    if (phoneChanged) await writeOutbox(scope, tx, "email", "account-phone-changed", {});
    return { status: "saved", fields };
  });
}

/**
 * `email:account-phone-changed` (tenant job, produced by the customer's own profile edit): "the mobile number on
 * your account has changed" to the account's address. Nothing for an erased account or another kind of scope.
 */
export async function sendPhoneChangedMail(
  scope: TenantScope,
  now: Date = new Date(),
): Promise<{ sent: boolean }> {
  if (scope.kind !== "customer") return { sent: false };
  const account = await ownAccountEmail(scope);
  if (!account || account.erasedAt) return { sent: false };
  const outcome = await sendTemplateFromJob("account-phone-changed", account.email, {
    changedOn: now,
  });
  return { sent: outcome.status === "sent" };
}
