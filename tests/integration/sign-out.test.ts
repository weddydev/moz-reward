import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { testOwnerDb as db } from "@/server/db/client";
import { pushSubscriptions, sessions } from "@/server/db/schema";
import { cookieHeaderFrom, createPasswordUser, TEST_PASSWORD } from "../fixtures/auth";

/**
 * P5-14 (security review of the sign-out follow-ups, MEDIUM): Better Auth's `/sign-out` swallows a session it could
 * not find or delete, clears the cookie and answers `success: true`, so a copy of the cookie would still work. Our
 * before hook deletes the session itself: a failure is a 503 that leaves every cookie as it was.
 */
const ORIGIN = "http://localhost:3000";
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  authRoute.POST(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

const sessionsOf = (userId: string) =>
  db().select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));
const pushOf = (userId: string) =>
  db()
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));

/** A signed-in account with a push subscription on this session. */
async function signedIn(): Promise<{ userId: string; cookie: string }> {
  const user = await createPasswordUser();
  const res = await post("/sign-in/email", { email: user.email, password: TEST_PASSWORD });
  expect(res.status).toBe(200);
  const [session] = await sessionsOf(user.id);
  if (!session) throw new Error("no session");
  await db()
    .insert(pushSubscriptions)
    .values({
      userId: user.id,
      sessionId: session.id,
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(18).toString("base64url")}`,
      p256dh: randomBytes(65).toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    });
  return { userId: user.id, cookie: cookieHeaderFrom(res).get("cookie") ?? "" };
}

/** Names of the cookies an answer expires. */
const cleared = (res: Response): string[] =>
  res.headers
    .getSetCookie()
    .filter((c) => /;\s*max-age=0/i.test(c))
    .map((c) => c.split("=")[0] ?? "");

describe("[P5-14] sign-out answers success only when the session is gone", () => {
  // This worker's own database; the grants come back whatever a test did.
  afterEach(async () => {
    await db().execute(sql`GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO moz_auth`);
  });

  it("[P5-14] the normal path: the session and its push subscription go, the session and shop cookies are cleared", async () => {
    const { userId, cookie } = await signedIn();
    const res = await post("/sign-out", {}, { cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true });
    expect(await sessionsOf(userId)).toEqual([]);
    expect(await pushOf(userId)).toEqual([]);
    expect(cleared(res).some((n) => n.endsWith("session_token"))).toBe(true);
    expect(cleared(res).some((n) => n.includes("shop"))).toBe(true);
  });

  it.each([
    ["the delete fails", sql`REVOKE DELETE ON sessions FROM moz_auth`],
    ["the lookup fails", sql`REVOKE SELECT ON sessions FROM moz_auth`],
  ])(
    "[P5-14] %s: 503, no cookie touched, the session kept; pressing again works",
    async (_, fault) => {
      const { userId, cookie } = await signedIn();
      await db().execute(fault);
      const failed = await post("/sign-out", {}, { cookie });
      expect(failed.status).toBe(503);
      expect(failed.headers.getSetCookie()).toEqual([]);
      expect(await failed.text()).not.toContain("success");
      expect(await sessionsOf(userId)).toHaveLength(1);
      expect(await pushOf(userId)).toHaveLength(1);

      await db().execute(sql`GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO moz_auth`);
      expect((await post("/sign-out", {}, { cookie })).status).toBe(200);
      expect(await sessionsOf(userId)).toEqual([]);
    },
  );

  it("[P5-14] with no session, one already gone or an expired one, sign-out still succeeds", async () => {
    expect((await post("/sign-out", {})).status).toBe(200);

    const { userId, cookie } = await signedIn();
    await db()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.userId, userId));
    expect((await post("/sign-out", {}, { cookie })).status).toBe(200);
    expect(await sessionsOf(userId)).toEqual([]);

    const again = await post("/sign-out", {}, { cookie });
    expect(again.status).toBe(200);
    expect(cleared(again).some((n) => n.endsWith("session_token"))).toBe(true);
  });

  it("[P5-14] a cookie whose signature doesn't match ends nobody's session", async () => {
    const { userId, cookie } = await signedIn();
    const other = await signedIn();
    // Another person's real signature: well formed, so only the HMAC check can refuse it.
    const signature = /session_token=[^.;]+\.([^;]+)/.exec(other.cookie)?.[1];
    expect(signature).toBeTruthy();
    const forged = cookie.replace(
      /(session_token=[^.;]+)\.[^;]+/,
      (_, token: string) => `${token}.${signature ?? ""}`,
    );
    expect(forged).not.toBe(cookie);
    expect((await post("/sign-out", {}, { cookie: forged })).status).toBe(200);
    expect(await sessionsOf(userId)).toHaveLength(1);
    expect(await sessionsOf(other.userId)).toHaveLength(1);
  });
});
