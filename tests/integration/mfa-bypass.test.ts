import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getAuth } from "@/server/auth/auth";
import { isPrivilegedEmail } from "@/server/auth/privileged";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { testOwnerDb as db } from "@/server/db/client";
import { sessions, twoFactors, users } from "@/server/db/schema";
import {
  TEST_PASSWORD,
  confirmSignInLink,
  cookieHeaderFrom,
  createPasswordUser,
  testEmail,
  totpFromUri,
} from "../fixtures/auth";
import {
  makeAdmin,
  makePlaceholderPasskey,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";
import { countEmailsTo, firstLink, latestEmailTo } from "../support/mailpit";

/**
 * Audit security #1 (critical): a staff/admin could sign in by email link or Google, register a passkey on
 * that non-MFA session, then sign in with the passkey and get an MFA-verified session (skipping password + TOTP).
 * #6: passkeys counted as MFA without user verification.
 */
const ORIGIN = { origin: "http://localhost:3000" };
const sendLink = (email: string) =>
  getAuth().api.signInMagicLink({
    body: { email, callbackURL: "/wallet" },
    headers: new Headers(ORIGIN),
    asResponse: true,
  });
const sessionsOf = async (userId: string) =>
  db().select().from(sessions).where(eq(sessions.userId, userId));
const registerOptions = (headers: Headers) =>
  getAuth().handler(
    new Request("http://localhost:3000/api/auth/passkey/generate-register-options", { headers }),
  );

/** A browser's cookies: every answer's Set-Cookie adds, replaces or (Max-Age=0) removes one. */
function browser(first: Response) {
  const cookies = new Map<string, string>();
  const take = (res: Response): void => {
    for (const line of res.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      if (attributes.some((a) => a.trim().toLowerCase() === "max-age=0")) cookies.delete(name);
      else cookies.set(name, pair.slice(at + 1));
    }
  };
  take(first);
  const headers = () =>
    new Headers({ ...ORIGIN, cookie: [...cookies].map(([n, v]) => `${n}=${v}`).join("; ") });
  return { take, headers };
}

async function staffUser() {
  const user = await createPasswordUser();
  const shop = await makeShop();
  await makeStaff(shop.id, user.id, "owner");
  return user;
}

describe("[P0-06] staff/admin MFA bypass is closed (audit security #1, #6)", () => {
  it("never emails a sign-in link to staff or admins, and answers exactly as for customers", async () => {
    const staff = await staffUser();
    const admin = await makeUser({ email: testEmail("admin") });
    await makeAdmin(admin.id, "owner");
    const customer = testEmail("customer");

    const staffRes = await sendLink(staff.email);
    const adminRes = await sendLink(admin.email);
    const customerRes = await sendLink(customer);
    expect([staffRes.status, adminRes.status]).toEqual([customerRes.status, customerRes.status]);
    expect(await staffRes.json()).toEqual(await customerRes.json());

    // SMTP is delivered in order: once the customer's email is in Mailpit, the earlier ones would be too.
    await latestEmailTo(customer);
    expect(await countEmailsTo(staff.email)).toBe(0);
    expect(await countEmailsTo(admin.email)).toBe(0);
  });

  it("treats a staff email as privileged whatever casing or spaces the request uses (no email link)", async () => {
    // Stored emails are lower case (DB CHECK users_email_lowercase, session-rotation.test.ts); the lookup must
    // still not fail open on a differently-cased request.
    const stored = testEmail("mixedcase");
    const [user] = await db().insert(users).values({ email: stored, name: "Owner" }).returning();
    const shop = await makeShop();
    await makeStaff(shop.id, user?.id ?? "", "owner");

    const mixed = stored.replace(/^./, (c) => c.toUpperCase());
    expect(await isPrivilegedEmail(mixed)).toBe(true);
    expect(await isPrivilegedEmail(`  ${stored.toUpperCase()} `)).toBe(true);
    await sendLink(mixed);
    const customer = testEmail("customer-after-mixed");
    await sendLink(customer);
    await latestEmailTo(customer);
    expect(await countEmailsTo(stored)).toBe(0);
  });

  it("refuses a sign-in link issued before the account became staff", async () => {
    const user = await makeUser({ email: testEmail("promoted"), password: null });
    await sendLink(user.email);
    const link = firstLink((await latestEmailTo(user.email)).text);
    expect(link).toBeDefined();

    const shop = await makeShop();
    await makeStaff(shop.id, user.id, "staff");
    const res = await confirmSignInLink(link!);
    expect(res.headers.get("location")).toMatch(/\/sign-in\/link-expired\?error=FORBIDDEN$/);
    expect(res.headers.getSetCookie().some((c) => c.includes("session_token="))).toBe(false);
    expect(await sessionsOf(user.id)).toEqual([]);
  });

  it("refuses passkey registration on a session that is not MFA-verified (password-only staff)", async () => {
    const staff = await staffUser();
    const signedIn = await getAuth().api.signInEmail({
      body: { email: staff.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    expect(signedIn.status).toBe(200);
    const res = await registerOptions(cookieHeaderFrom(signedIn));
    expect(res.status).toBe(403);
  });

  it("refuses passkey registration for customers signed in by email link", async () => {
    const email = testEmail("customer-passkey");
    await sendLink(email);
    const link = firstLink((await latestEmailTo(email)).text);
    const signedIn = await confirmSignInLink(link!);
    const res = await registerOptions(cookieHeaderFrom(signedIn));
    expect(res.status).toBe(403);
  });

  it("refuses to turn off two-step verification for staff, leaving it fully on (security review row 3)", async () => {
    const staff = await staffUser();
    const signedIn = await getAuth().api.signInEmail({
      body: { email: staff.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    const headers = cookieHeaderFrom(signedIn);
    const enabled = await getAuth().api.enableTwoFactor({
      body: { password: TEST_PASSWORD },
      headers,
    });
    if (enabled.method !== "totp") throw new Error("expected TOTP enrolment");
    // Enrolment verification issues a fresh (MFA) session cookie; use it.
    const verified = await getAuth().api.verifyTOTP({
      body: { code: totpFromUri(enabled.totpURI) },
      headers,
      asResponse: true,
    });
    const mfaHeaders = cookieHeaderFrom(verified);

    const res = await getAuth().handler(
      new Request("http://localhost:3000/api/auth/two-factor/disable", {
        method: "POST",
        headers: { ...Object.fromEntries(mfaHeaders), "content-type": "application/json" },
        body: JSON.stringify({ password: TEST_PASSWORD }),
      }),
    );
    // P0-19: the endpoint is disabled for everyone (404); before that our gate refused it (403).
    expect(res.status).toBe(404);
    const [row] = await db().select().from(users).where(eq(users.id, staff.id));
    expect(row?.twoFactorEnabled).toBe(true);
    expect(
      await db().select().from(twoFactors).where(eq(twoFactors.userId, staff.id)),
    ).toHaveLength(1);
  });

  it("lets staff change their password; the new session must pass MFA again (security review row 3)", async () => {
    const staff = await staffUser();
    const signedIn = await getAuth().api.signInEmail({
      body: { email: staff.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    const res = await getAuth().api.changePassword({
      body: {
        currentPassword: TEST_PASSWORD,
        newPassword: "a-brand-new-password-2026",
        revokeOtherSessions: true,
      },
      headers: cookieHeaderFrom(signedIn),
      asResponse: true,
    });
    expect(res.status).toBe(200);
    const rows = await sessionsOf(staff.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.mfaVerified).toBe(false);
    const again = await getAuth().api.signInEmail({
      body: { email: staff.email, password: "a-brand-new-password-2026" },
      asResponse: true,
    });
    expect(again.status).toBe(200);
  });

  it("allows passkey registration on an MFA-verified session and requires user verification", async () => {
    const staff = await staffUser();
    const signedIn = await getAuth().api.signInEmail({
      body: { email: staff.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    // Same state a TOTP verification produces (proved in auth-flows.test.ts).
    await db().update(sessions).set({ mfaVerified: true }).where(eq(sessions.userId, staff.id));
    // P5-07 (HIGH-3): the ceremony also needs a passkey-add step-up grant for this session
    // (refusal without one: passkey-step-up.test.ts).
    const [session] = await db().select().from(sessions).where(eq(sessions.userId, staff.id));
    await storeStepUpGrant({
      sessionId: session?.id ?? "",
      userId: staff.id,
      passkeyTarget: `add:${staff.id}`,
      purpose: "passkey-add",
    });
    const res = await registerOptions(cookieHeaderFrom(signedIn));
    expect(res.status).toBe(200);
    const options = (await res.json()) as {
      authenticatorSelection?: { userVerification?: string };
    };
    expect(options.authenticatorSelection?.userVerification).toBe("required");
  });
});

describe("[P0-06] first enrolment can't stand in for the second factor (audit security #5)", () => {
  it("verifying the code while enrolling leaves no MFA-verified session; only the sign-in challenge creates one", async () => {
    const user = await staffUser();
    const first = await getAuth().api.signInEmail({
      body: { email: user.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    const headers = cookieHeaderFrom(first);
    const enabled = await getAuth().api.enableTwoFactor({
      body: { password: TEST_PASSWORD },
      headers,
    });
    if (enabled.method !== "totp") throw new Error("expected TOTP enrolment");
    // Someone holding only the password enrols and verifies a code from *their* app…
    await getAuth().api.verifyTOTP({ body: { code: totpFromUri(enabled.totpURI) }, headers });
    // …but no session of this account may count as MFA-verified from that.
    expect((await sessionsOf(user.id)).map((s) => s.mfaVerified)).not.toContain(true);

    // The real sign-in challenge (password, then code with the two-factor cookie) still works.
    const challenge = await getAuth().api.signInEmail({
      body: { email: user.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    const verified = await getAuth().api.verifyTOTP({
      body: { code: totpFromUri(enabled.totpURI) },
      headers: cookieHeaderFrom(challenge),
      asResponse: true,
    });
    const { token } = (await verified.json()) as { token: string };
    const rows = await sessionsOf(user.id);
    expect(rows.find((s) => s.token === token)?.mfaVerified).toBe(true);
  });

  // FOLLOWUPS 395 (P5-07 D2 LOW 7): the password step expires the old session cookie, so the code step of a browser
  // that still held a live session is a sign-in challenge like any other, and one code is enough.
  it.each(["their own", "someone else's"])(
    "a browser still holding %s live session gets an MFA-verified session from one code",
    async (whose) => {
      const user = await staffUser();
      const signIn = (email: string, headers = new Headers(ORIGIN)) =>
        getAuth().api.signInEmail({
          body: { email, password: TEST_PASSWORD },
          headers,
          asResponse: true,
        });
      const own = browser(await signIn(user.email));
      const enabled = await getAuth().api.enableTwoFactor({
        body: { password: TEST_PASSWORD },
        headers: own.headers(),
      });
      if (enabled.method !== "totp") throw new Error("expected TOTP enrolment");
      const code = () => ({ code: totpFromUri(enabled.totpURI) });
      own.take(
        await getAuth().api.verifyTOTP({ body: code(), headers: own.headers(), asResponse: true }),
      );

      const jar = whose === "their own" ? own : browser(await signIn((await staffUser()).email));
      expect(await getAuth().api.getSession({ headers: jar.headers() })).not.toBeNull();

      jar.take(await signIn(user.email, jar.headers()));
      expect(await getAuth().api.getSession({ headers: jar.headers() })).toBeNull();
      const verified = await getAuth().api.verifyTOTP({
        body: code(),
        headers: jar.headers(),
        asResponse: true,
      });
      expect(verified.status).toBe(200);
      jar.take(verified);
      const now = await getAuth().api.getSession({ headers: jar.headers() });
      expect(now?.user.id).toBe(user.id);
      const row = (await sessionsOf(user.id)).find((s) => s.token === now?.session.token);
      expect(row?.mfaVerified).toBe(true);
    },
  );
});

describe("[P0-06] breached passwords are refused when a password is set", () => {
  it("change-password to a known-breached password fails with a clear message; the old one keeps working", async () => {
    const staff = await staffUser();
    await makePlaceholderPasskey(staff.id);
    const signedIn = await getAuth().api.signInEmail({
      body: { email: staff.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    // Through the HTTP handler, as the browser calls it (getAuth().api rethrows before-hook errors).
    const headers = cookieHeaderFrom(signedIn);
    headers.set("origin", ORIGIN.origin);
    headers.set("content-type", "application/json");
    const res = await getAuth().handler(
      new Request(`${ORIGIN.origin}/api/auth/change-password`, {
        method: "POST",
        headers,
        body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: "password123456" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message?: string }).message).toMatch(/data breach/);
    const again = await getAuth().api.signInEmail({
      body: { email: staff.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    expect(again.status).toBe(200);
  });
});
