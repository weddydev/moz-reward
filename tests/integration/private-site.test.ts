import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REFUSAL_CODES } from "@/lib/customer-admin";
import { newId } from "@/lib/id";
import { TURNSTILE_BYPASS_TOKEN } from "@/lib/turnstile";
import { getAuth } from "@/server/auth/auth";
import { testOwnerDb as db } from "@/server/db/client";
import { accounts, sessions, users } from "@/server/db/schema";
import type * as EnvModule from "@/server/env";
import { confirmSignInLink, cookieHeaderFrom, testEmail } from "../fixtures/auth";
import { makeUser } from "../fixtures/factories";
import { countEmailsTo, firstLink, latestEmailTo } from "../support/mailpit";

/**
 * W3 (docs/plans/private-production.md §1, tests 2): while the site is private, only a listed address gets a new
 * account, and only a listed address or an existing account gets a sign-in link. Google is switched on for this file
 * alone, before the auth instance is built; its token endpoint is answered here.
 */
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  const google = {
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-only-google-secret",
  };
  return { ...actual, env: () => ({ ...actual.env(), ...google }) };
});

const ORIGIN = "http://localhost:3000";

const lock = (...listed: string[]): void => {
  vi.stubEnv("SITE_ACCESS", "private");
  // Never an empty list here: "nobody" is one address no test uses.
  vi.stubEnv("ACCESS_ALLOWLIST", [`nobody-${newId()}@test.moz.invalid`, ...listed].join(","));
};

beforeEach(() => {
  vi.stubEnv("SITE_ACCESS", undefined);
  vi.stubEnv("ACCESS_ALLOWLIST", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const requestLink = (email: string): Promise<Response> =>
  getAuth().handler(
    new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        "x-turnstile-token": TURNSTILE_BYPASS_TOKEN,
      },
      body: JSON.stringify({
        email,
        callbackURL: "/wallet",
        errorCallbackURL: "/sign-in/link-expired",
      }),
    }),
  );

/** Rows the address has: its user, and that user's accounts and sessions. */
async function rowsOf(
  email: string,
): Promise<{ users: number; accounts: number; sessions: number }> {
  const found = await db().select({ id: users.id }).from(users).where(eq(users.email, email));
  const id = found[0]?.id;
  if (!id) return { users: 0, accounts: 0, sessions: 0 };
  const [a, s] = await Promise.all([
    db().select().from(accounts).where(eq(accounts.userId, id)),
    db().select().from(sessions).where(eq(sessions.userId, id)),
  ]);
  return { users: found.length, accounts: a.length, sessions: s.length };
}
const NONE = { users: 0, accounts: 0, sessions: 0 };

describe("[P5-14] W3: the emailed sign-in link while the site is private", () => {
  it("an unlisted address gets the same answer as a listed one, and no mail", async () => {
    const stranger = testEmail("w3-stranger");
    const listed = testEmail("w3-listed");
    lock(listed);
    const refused = await requestLink(stranger);
    const sent = await requestLink(listed.toUpperCase());
    expect(refused.status).toBe(200);
    expect(refused.status).toBe(sent.status);
    expect(await refused.json()).toEqual(await sent.json());
    await latestEmailTo(listed); // the later mail arrived, so the first would have too
    expect(await countEmailsTo(stranger)).toBe(0);
  });

  it("a listed address signs in and gets its account", async () => {
    const listed = testEmail("w3-new");
    lock(listed);
    await requestLink(listed);
    const link = firstLink((await latestEmailTo(listed)).text) ?? "";
    const res = await confirmSignInLink(link);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/wallet`);
    expect(await rowsOf(listed)).toMatchObject({ users: 1, sessions: 1 });
  });

  it("an existing account that isn't listed still gets its link and signs in", async () => {
    const email = testEmail("w3-existing");
    await makeUser({ email, password: null });
    lock();
    await requestLink(` ${email.toUpperCase()}`.trim());
    const link = firstLink((await latestEmailTo(email)).text) ?? "";
    expect((await confirmSignInLink(link)).headers.get("location")).toBe(`${ORIGIN}/wallet`);
    expect(await rowsOf(email)).toMatchObject({ users: 1, sessions: 1 });
  });

  it("a link sent before the lock opens no account, and the person is told why", async () => {
    const email = testEmail("w3-before");
    await requestLink(email);
    const link = firstLink((await latestEmailTo(email)).text) ?? "";
    lock();
    const res = await confirmSignInLink(link);
    const to = new URL(res.headers.get("location") ?? "");
    expect(to.pathname).toBe("/sign-in/link-expired");
    expect(to.searchParams.get("error")).toBe(SIGN_IN_REFUSAL_CODES.notInvited);
    expect(res.headers.getSetCookie().some((c) => c.includes("session_token="))).toBe(false);
    expect(await rowsOf(email)).toEqual(NONE);
  });
});

describe("[P5-14] W3: Google sign-in while the site is private", () => {
  const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

  /** The whole redirect flow; Google's token endpoint answers with an ID token for `email`. */
  async function google(email: string): Promise<URL> {
    const started = await getAuth().handler(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          provider: "google",
          callbackURL: "/wallet",
          errorCallbackURL: "/sign-in?error=google",
        }),
      }),
    );
    expect(started.status).toBe(200);
    const authUrl = new URL(((await started.json()) as { url: string }).url);
    const now = Math.floor(Date.now() / 1000);
    const nonce = authUrl.searchParams.get("nonce");
    const idToken = `${b64({ alg: "RS256", kid: "test" })}.${b64({
      iss: "https://accounts.google.com",
      aud: "test-client-id",
      sub: newId(),
      email,
      email_verified: true,
      name: "Test Person",
      iat: now,
      exp: now + 600,
      ...(nonce ? { nonce } : {}),
    })}.c2ln`;
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://oauth2.googleapis.com/token"))
        return Promise.reject(new Error(`unexpected request to ${new URL(url).host}`));
      return Promise.resolve(
        Response.json({
          access_token: "at",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 600,
        }),
      );
    });
    const state = authUrl.searchParams.get("state") ?? "";
    const res = await getAuth().handler(
      new Request(`${ORIGIN}/api/auth/callback/google?code=c&state=${encodeURIComponent(state)}`, {
        headers: cookieHeaderFrom(started),
      }),
    );
    expect(res.status).toBe(302);
    return new URL(res.headers.get("location") ?? "", ORIGIN);
  }

  it("an unlisted Google address gets no account and lands on sign-in with our code", async () => {
    const email = testEmail("w3-google-stranger");
    lock();
    const to = await google(email);
    expect(to.pathname).toBe("/sign-in");
    expect(to.searchParams.getAll("error")).toContain(SIGN_IN_REFUSAL_CODES.notInvited);
    expect(await rowsOf(email)).toEqual(NONE);
  });

  it("a listed Google address gets its account; with the lock off everyone does", async () => {
    const listed = testEmail("w3-google-listed");
    lock(listed);
    expect((await google(listed)).pathname).toBe("/wallet");
    expect(await rowsOf(listed)).toEqual({ users: 1, accounts: 1, sessions: 1 });
    vi.stubEnv("SITE_ACCESS", undefined);
    const anyone = testEmail("w3-google-open");
    expect((await google(anyone)).pathname).toBe("/wallet");
    expect(await rowsOf(anyone)).toEqual({ users: 1, accounts: 1, sessions: 1 });
  });
});
