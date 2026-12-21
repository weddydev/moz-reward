import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, customerProfiles, outbox, users } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { readOwnProfile } from "@/server/repos/profiles";
import { phoneBlindIndex } from "@/server/security/field-keys";
import {
  PROFILE_FRESH_SIGN_IN_MIN,
  PROFILE_MESSAGES,
  type ProfileEdit,
  sendPhoneChangedMail,
  updateOwnProfile,
} from "@/server/services/profile";
import { makeCustomerProfile, makeUser, setCustomerPhone } from "@/server/testing/factories";
import { latestEmailTo } from "../support/mailpit";

/**
 * P5-01 step C (plan §4 [6]; PRODUCT §17 "profile edit"): the customer edits their own name, UK mobile and birthday
 * from Me. The phone is sealed under the current key with its blind index, as the join flow stores it. A phone change
 * is a recovery fact (account recovery takes member ID + phone as proof), so it needs a sign-in in the last 15 minutes
 * and sends a security notice to the account's email. The audit row names the fields only, never a value.
 */
const IP = "203.0.113.61";
const MIN = 60_000;
const OLD_PHONE = "+447700900111";
const NEW_PHONE = "+447400900222"; // valid: the service reads what is typed (DI-02)

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function member() {
  const user = await makeUser({ password: null, name: "Priya Edits" });
  await makeCustomerProfile(user.id, {
    fullName: "Priya Edits",
    birthdayDay: 3,
    birthdayMonth: 4,
  });
  await setCustomerPhone(user.id, OLD_PHONE);
  return { user, scope: mintCustomerScope({ userId: user.id }) };
}

const current: ProfileEdit = {
  fullName: "Priya Edits",
  phone: "07700 900111", // the form's prefill of OLD_PHONE
  birthday: { day: 3, month: 4 },
};

const edit = (
  m: Awaited<ReturnType<typeof member>>,
  change: Partial<ProfileEdit>,
  sessionCreatedAt: Date | null = new Date(),
) =>
  updateOwnProfile(
    m.scope,
    { ...current, ...change },
    { sessionCreatedAt, ip: IP, phoneCountries: ["GB"] },
  );

const audits = (userId: string) =>
  db()
    .select({ meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.actorId, userId), eq(auditLogs.action, "profile.updated")));

const phoneMails = (userId: string) =>
  db()
    .select({ payload: outbox.payload })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "email"),
        eq(outbox.jobName, "account-phone-changed"),
        eq(outbox.scopeUserId, userId),
      ),
    );

describe("[P5-01] edit profile from Me", () => {
  it("saves a new name and birthday; the audit names the fields, never a value; no phone mail", async () => {
    const m = await member();
    const stale = new Date(Date.now() - 60 * MIN);
    // Name and birthday need no fresh sign-in.
    expect(
      await edit(m, { fullName: "Priya New", birthday: { day: 29, month: 2 } }, stale),
    ).toEqual({ status: "saved", fields: ["name", "birthday"] });
    const saved = await readOwnProfile(m.scope);
    expect(saved).toMatchObject({
      fullName: "Priya New",
      phoneE164: OLD_PHONE,
      birthday: { day: 29, month: 2 },
    });
    const rows = await audits(m.user.id);
    expect(rows.map((r) => r.meta)).toEqual([{ fields: ["name", "birthday"] }]);
    expect(JSON.stringify(rows)).not.toContain("Priya New");
    expect(await phoneMails(m.user.id)).toEqual([]);

    // Removing the birthday is a change too.
    expect(await edit(m, { fullName: "Priya New", birthday: null }, stale)).toEqual({
      status: "saved",
      fields: ["birthday"],
    });
    expect((await readOwnProfile(m.scope))?.birthday).toBeNull();
  });

  it("nothing changed: no write, no audit", async () => {
    const m = await member();
    const [before] = await db()
      .select({ updatedAt: customerProfiles.updatedAt })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, m.user.id));
    expect(await edit(m, {})).toEqual({ status: "unchanged", fields: [] });
    const [after] = await db()
      .select({ updatedAt: customerProfiles.updatedAt })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, m.user.id));
    expect(after?.updatedAt).toEqual(before?.updatedAt);
    expect(await audits(m.user.id)).toEqual([]);
  });

  it("a new phone is sealed with its blind index, audited by field, and queues one security mail (no ids or number in it)", async () => {
    const m = await member();
    expect(await edit(m, { phone: "07400 900222" })).toEqual({
      status: "saved",
      fields: ["phone"],
    });
    expect((await readOwnProfile(m.scope))?.phoneE164).toBe(NEW_PHONE);
    const [row] = await db()
      .select({ hash: customerProfiles.phoneHash, enc: customerProfiles.phoneEnc })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, m.user.id));
    expect(row?.hash).toBe(phoneBlindIndex(NEW_PHONE));
    expect(row?.enc).not.toContain("7400900222");
    expect((await audits(m.user.id)).map((r) => r.meta)).toEqual([{ fields: ["phone"] }]);
    const mails = await phoneMails(m.user.id);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.payload).toEqual({ v: 1, data: {} });

    // The worker sends it, as the customer, to the account's own address.
    expect(await sendPhoneChangedMail(m.scope)).toEqual({ sent: true });
    const mail = await latestEmailTo(m.user.email, { subject: "mobile number" });
    expect(mail.subject).toBe("The mobile number on your Moz Rewards account has changed");
    expect(mail.text).not.toContain("7400900222");
  });

  it.each([
    [
      "a sign-in older than 15 minutes",
      new Date(Date.now() - (PROFILE_FRESH_SIGN_IN_MIN * MIN + 1)),
    ],
    ["no session start", null],
  ])("a phone change after %s asks for a fresh sign-in and changes nothing", async (_n, at) => {
    const m = await member();
    const err = await appError(() =>
      edit(m, { fullName: "Also Changed", phone: "07400 900222" }, at),
    );
    expect(err.code).toBe("REAUTH_REQUIRED");
    expect(err.message).toBe(PROFILE_MESSAGES.phoneReauth);
    expect(await readOwnProfile(m.scope)).toMatchObject({
      fullName: "Priya Edits",
      phoneE164: OLD_PHONE,
    });
    expect(await audits(m.user.id)).toEqual([]);
    expect(await phoneMails(m.user.id)).toEqual([]);
  });

  it("an account without a customer profile gets NOT_FOUND", async () => {
    const user = await makeUser({ password: null });
    const err = await appError(() =>
      updateOwnProfile(mintCustomerScope({ userId: user.id }), current, {
        sessionCreatedAt: new Date(),
        ip: IP,
        phoneCountries: ["GB"],
      }),
    );
    expect(err.code).toBe("NOT_FOUND");
    expect(err.message).toBe(PROFILE_MESSAGES.noProfile);
  });

  it("the phone mail is not sent for an erased account", async () => {
    const m = await member();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, m.user.id));
    expect(await sendPhoneChangedMail(m.scope)).toEqual({ sent: false });
  });
});
