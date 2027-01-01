import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { passkeyRp } from "@/server/auth/passkey-rp";
import type * as Passkeys from "@/server/auth/passkeys";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, outbox, passkeys, sessions } from "@/server/db/schema";
import { log } from "@/server/log";
import { createPasswordUser } from "../fixtures/auth";
import { makeShop, makeStaff } from "../fixtures/factories";
import {
  registerSoftPasskey,
  type SoftAuthenticator,
  softAuthenticator,
} from "../support/webauthn";

/**
 * P5-14 (SECURITY §2): adding a passkey through our auth route. A credential that is already on an account, anyone's,
 * is refused with the answer every failed registration gets, and nothing is recorded or emailed about it.
 */
const fail = vi.hoisted(() => ({ keep: false, drop: false }));
vi.mock("@/server/auth/passkeys", async (importOriginal) => {
  const actual = await importOriginal<typeof Passkeys>();
  const down = () => Promise.reject(new Error("no database"));
  return {
    ...actual,
    keepNewPasskey: (...a: Parameters<typeof Passkeys.keepNewPasskey>) =>
      fail.keep ? down() : actual.keepNewPasskey(...a),
    dropNewPasskey: (...a: Parameters<typeof Passkeys.dropNewPasskey>) =>
      fail.drop ? down() : actual.dropNewPasskey(...a),
  };
});
afterEach(() => {
  fail.keep = false;
  fail.drop = false;
  vi.restoreAllMocks();
});

type Member = { userId: string; sessionId: string; cookie: string };

async function staffSession(): Promise<Member> {
  const user = await createPasswordUser();
  await makeStaff((await makeShop()).id, user.id, "owner");
  const h = (await getAuth().$context) as unknown as {
    test?: {
      login(o: {
        userId: string;
      }): Promise<{ token: string; cookies: Array<{ name: string; value: string }> }>;
    };
  };
  if (!h.test) throw new Error("test utilities unavailable");
  const { token, cookies } = await h.test.login({ userId: user.id });
  const [session] = await db()
    .update(sessions)
    .set({ mfaVerified: true })
    .where(eq(sessions.token, token))
    .returning({ id: sessions.id });
  if (!session) throw new Error("no session");
  return {
    userId: user.id,
    sessionId: session.id,
    cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
  };
}

/** The whole ceremony; `sentId` replaces the id the body names, `challenge` the one that was issued. */
async function register(
  m: Member,
  auth: SoftAuthenticator,
  change: { sentId?: string; challenge?: string } = {},
): Promise<Response> {
  const { origin, rpID } = passkeyRp();
  await storeStepUpGrant({
    sessionId: m.sessionId,
    userId: m.userId,
    passkeyTarget: `add:${m.userId}`,
    purpose: "passkey-add",
  });
  const options = await authRoute.GET(
    new Request(`${origin}/api/auth/passkey/generate-register-options`, {
      headers: { origin, cookie: m.cookie },
    }),
  );
  expect(options.status).toBe(200);
  const { challenge } = (await options.json()) as { challenge: string };
  const issued = options.headers.getSetCookie().map((c) => c.split(";")[0] ?? "");
  const made = auth.attest({ challenge: change.challenge ?? challenge, origin, rpID });
  const id = change.sentId ?? made.id;
  return authRoute.POST(
    new Request(`${origin}/api/auth/passkey/verify-registration`, {
      method: "POST",
      headers: {
        origin,
        cookie: [m.cookie, ...issued].join("; "),
        "content-type": "application/json",
      },
      body: JSON.stringify({ response: { ...made, id, rawId: id }, name: "My phone" }),
    }),
  );
}

const holders = async (auth: SoftAuthenticator): Promise<string[]> =>
  (
    await db()
      .select({ userId: passkeys.userId })
      .from(passkeys)
      .where(eq(passkeys.credentialID, auth.credentialID))
  ).map((r) => r.userId);

/** "Passkey added" audit rows and emails for this account. */
async function recorded(userId: string): Promise<{ audits: number; mails: number }> {
  const audits = await db()
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(and(eq(auditLogs.actorId, userId), eq(auditLogs.action, "auth.passkey_added")));
  const mails = await db()
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        eq(outbox.jobName, "passkey-changed"),
        sql`${outbox.payload}->'data'->>'userId' = ${userId}`,
      ),
    );
  return { audits: audits.length, mails: mails.length };
}

describe("[P5-14] adding a passkey", () => {
  it("our wrapper keeps Better Auth's own schema check, and the schema passes it", async () => {
    const { checkSchema } = await getAuth().$context;
    expect(checkSchema).toBeDefined();
    await checkSchema?.();
  });

  it("a new one is stored, recorded and emailed", async () => {
    const m = await staffSession();
    const auth = softAuthenticator();
    expect((await register(m, auth)).status).toBe(200);
    expect(await holders(auth)).toEqual([m.userId]);
    expect(await recorded(m.userId)).toEqual({ audits: 1, mails: 1 });
  });

  it("one that is on an account already is refused like any failed registration, without a trace", async () => {
    const owner = await staffSession();
    const taken = softAuthenticator();
    await registerSoftPasskey(owner.userId, taken);

    // What any failed registration answers.
    const other = await staffSession();
    const failed = await register(other, softAuthenticator(), {
      challenge: Buffer.from(newId()).toString("base64url"),
    });
    const usual = { status: failed.status, body: (await failed.json()) as unknown };
    expect(usual.status).toBe(400);

    // Someone else's, someone else's under another id in the body, and the account's own.
    const attempts = [
      () => register(other, taken),
      () => register(other, taken, { sentId: softAuthenticator().credentialID }),
      () => register(owner, taken),
    ];
    for (const attempt of attempts) {
      const res = await attempt();
      expect({ status: res.status, body: (await res.json()) as unknown }).toEqual(usual);
    }
    expect(await holders(taken)).toEqual([owner.userId]);
    expect(await recorded(other.userId)).toEqual({ audits: 0, mails: 0 });
    expect(await recorded(owner.userId)).toEqual({ audits: 0, mails: 0 });
  });

  it("the same credential on two accounts at the same moment: the database keeps one, the other is refused", async () => {
    const [owner, other] = [await staffSession(), await staffSession()];
    const shared = softAuthenticator();
    let answer: Promise<Response> | undefined;
    // The first one is stored but not committed yet, so the second's check can't see it.
    await db().transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO passkeys (id, public_key, user_id, credential_id, counter, device_type, backed_up)
        VALUES (${newId()}::uuid, 'x', ${owner.userId}::uuid, ${shared.credentialID}, 0, 'singleDevice', false)`);
      let settled = false;
      answer = register(other, shared).finally(() => (settled = true));
      await expect
        .poll(async () => {
          const [w] = await db().execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query ILIKE '%insert into "passkeys"%'`);
          return settled || (w?.n ?? 0) > 0;
        })
        .toBe(true);
    });
    const res = await answer;
    expect(await holders(shared)).toEqual([owner.userId]);
    // What any failed registration answers (the test above), not the plugin's 500.
    expect(res?.status).toBe(400);
    expect(await res?.json()).toMatchObject({ code: "FAILED_TO_VERIFY_REGISTRATION" });
    expect(await recorded(other.userId)).toEqual({ audits: 0, mails: 0 });
  });

  it("the check reads the verified credential, not the id the body names", async () => {
    const owner = await staffSession();
    const taken = softAuthenticator();
    await registerSoftPasskey(owner.userId, taken);
    const other = await staffSession();
    const fresh = softAuthenticator();
    expect((await register(other, fresh, { sentId: taken.credentialID })).status).toBe(200);
    expect(await holders(fresh)).toEqual([other.userId]);
    expect(await holders(taken)).toEqual([owner.userId]);
  });

  it("a two-step reset that lands while it is being stored wins: refused, no passkey, nothing recorded", async () => {
    const m = await staffSession();
    const auth = softAuthenticator();
    let answer: Promise<Response> | undefined;
    // The reset's work (the shop team's and the admin team's), held open just before it commits.
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM users WHERE id = ${m.userId}::uuid FOR UPDATE`);
      answer = register(m, auth);
      await expect
        .poll(async () => {
          const [w] = await db().execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query ILIKE '%insert into "passkeys"%'`);
          return w?.n;
        })
        .toBeGreaterThan(0);
      await tx.delete(passkeys).where(eq(passkeys.userId, m.userId));
      await tx.delete(sessions).where(eq(sessions.userId, m.userId));
    });
    const res = await answer;
    expect(res?.status).toBe(403);
    expect(await holders(auth)).toEqual([]);
    expect(await recorded(m.userId)).toEqual({ audits: 0, mails: 0 });
  });

  it("whether it may stay can't be read: refused and taken off again, nothing recorded", async () => {
    const m = await staffSession();
    const auth = softAuthenticator();
    fail.keep = true;
    const res = await register(m, auth);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { message: string }).message).toMatch(/passkey wasn't added/);
    expect(await holders(auth)).toEqual([]);
    expect(await recorded(m.userId)).toEqual({ audits: 0, mails: 0 });
  });

  it("nor can it be taken off: still refused, and an error names the account and the passkey for a person to put right", async () => {
    const m = await staffSession();
    const auth = softAuthenticator();
    const error = vi.spyOn(log(), "error").mockImplementation(() => undefined);
    fail.keep = true;
    fail.drop = true;
    expect((await register(m, auth)).status).toBe(503);
    const [left] = await db().select().from(passkeys).where(eq(passkeys.userId, m.userId));
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: m.userId, passkeyId: left?.id }),
      "new passkey neither checked nor removed",
    );
    expect(await recorded(m.userId)).toEqual({ audits: 0, mails: 0 });
  });
});
