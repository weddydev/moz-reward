import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { getAuth } from "@/server/auth/auth";
import { passkeyRp } from "@/server/auth/passkey-rp";
import { advancePasskeyCounter } from "@/server/auth/passkey-sign-in";
import { beginSecondFactor, STAFF_LOGIN } from "@/server/auth/staff-login";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, outbox, passkeys, sessions } from "@/server/db/schema";
import { securityAlert } from "@/server/security/alert";
import type * as RequestModule from "@/server/security/request";
import { cookieHeaderFrom, createPasswordUser } from "../fixtures/auth";
import { makeShop, makeStaff } from "../fixtures/factories";
import {
  registerSoftPasskey,
  type SoftAuthenticator,
  softAuthenticator,
} from "../support/webauthn";

/**
 * P5-14 (P5-07 D2 security review LOW 5; SECURITY §2): passkey sign-in through our auth route. The counter must move,
 * failures are counted per user and address (never on the account alone), and every refusal reads the same.
 */
vi.mock("@/server/security/request", async (importOriginal) => {
  const actual = await importOriginal<typeof RequestModule>();
  return { ...actual, clientIp: (headers: Headers) => actual.clientIp(headers, "caddy") };
});
vi.mock("@/server/security/alert", () => ({ securityAlert: vi.fn(), opsAlert: vi.fn() }));

afterEach(() => {
  vi.mocked(securityAlert).mockClear();
});

/** Unique per call (limiter state outlives a run): a random /64 in the documentation range. */
const address = (): string => `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}::1`;

async function staffWithPasskey(counter = 0) {
  const user = await createPasswordUser();
  await makeStaff((await makeShop()).id, user.id, "owner");
  const auth = softAuthenticator();
  await registerSoftPasskey(user.id, auth, counter);
  return { userId: user.id, auth };
}

/** The options call: its challenge and the cookie that carries it. */
async function begin(ip: string): Promise<{ challenge: string; headers: Headers }> {
  const { origin } = passkeyRp();
  const res = await authRoute.GET(
    new Request(`${origin}/api/auth/passkey/generate-authenticate-options`, {
      headers: { origin, "x-forwarded-for": ip },
    }),
  );
  expect(res.status).toBe(200);
  const { challenge } = (await res.json()) as { challenge: string };
  const headers = cookieHeaderFrom(res);
  headers.set("content-type", "application/json");
  headers.set("x-forwarded-for", ip);
  return { challenge, headers };
}

type Attempt = {
  auth: SoftAuthenticator;
  ip: string;
  counter: number;
  uv?: boolean;
  /** Signs with this key instead, under `auth`'s credential id. */
  signedBy?: SoftAuthenticator;
};

async function prepare({ auth, ip, counter, uv = true, signedBy }: Attempt): Promise<Request> {
  const { challenge, headers } = await begin(ip);
  const { origin, rpID } = passkeyRp();
  const assertion = (signedBy ?? auth).assert({ challenge, origin, rpID, counter, uv });
  return new Request(`${origin}/api/auth/passkey/verify-authentication`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      response: {
        ...assertion,
        id: auth.credentialID,
        rawId: auth.credentialID,
        clientExtensionResults: {},
      },
    }),
  });
}

const signIn = async (attempt: Attempt): Promise<Response> =>
  authRoute.POST(await prepare(attempt));

const counterOf = async (userId: string): Promise<number | undefined> =>
  (await db().select().from(passkeys).where(eq(passkeys.userId, userId)))[0]?.counter;
const sessionsOf = async (userId: string): Promise<number> =>
  (await db().select().from(sessions).where(eq(sessions.userId, userId))).length;
const failuresOf = async (userId: string): Promise<number> =>
  (
    await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, userId), eq(auditLogs.action, "auth.sign_in_failed")))
  ).length;

const REFUSED = {
  code: "AUTHENTICATION_FAILED",
  message: "That passkey didn't work. Try again, or use your email and password.",
};

describe("[P5-14] passkey sign-in: the counter", () => {
  it("a normal sign-in works and moves the counter; the next one needs a higher counter", async () => {
    const { userId, auth } = await staffWithPasskey();
    expect((await signIn({ auth, ip: address(), counter: 1 })).status).toBe(200);
    expect(await counterOf(userId)).toBe(1);
    expect((await signIn({ auth, ip: address(), counter: 2 })).status).toBe(200);
    expect(await sessionsOf(userId)).toBe(2);
  });

  it("a synced passkey (always 0) signs in every time", async () => {
    const { userId, auth } = await staffWithPasskey();
    for (let i = 0; i < 3; i += 1) {
      expect((await signIn({ auth, ip: address(), counter: 0 })).status).toBe(200);
    }
    expect(await counterOf(userId)).toBe(0);
  });

  it.each([5, 3, 0])("a stored counter of 5 refuses %i, without a session", async (counter) => {
    const { userId, auth } = await staffWithPasskey(5);
    const res = await signIn({ auth, ip: address(), counter });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(REFUSED);
    expect(await sessionsOf(userId)).toBe(0);
    expect(await counterOf(userId)).toBe(5);
  });

  it("two sign-ins at once with the same counter: exactly one passes", async () => {
    const { userId, auth } = await staffWithPasskey(5);
    const requests = [
      await prepare({ auth, ip: address(), counter: 6 }),
      await prepare({ auth, ip: address(), counter: 6 }),
    ];
    // Both read the stored counter (5) before either may write: the row stays locked until both wait on it.
    const answers = await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM passkeys WHERE user_id = ${userId} FOR UPDATE`);
      const both = Promise.all(requests.map((r) => authRoute.POST(r)));
      await vi.waitFor(async () => {
        const [row] = await db().execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%update%passkeys%'`);
        expect(row?.n).toBe(2);
      });
      return { both };
    });
    const statuses = (await answers.both).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 401]);
    expect(await sessionsOf(userId)).toBe(1);
  });

  it("two sign-ins landing in reverse order: the later counter stays", async () => {
    const { userId, auth } = await staffWithPasskey(5);
    // The library writes the counter once more after our check: hold that write of the first sign-in (6) back
    // until the second (7) is done.
    const { adapter } = await getAuth().$context;
    const write = adapter.update.bind(adapter);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(adapter, "update").mockImplementation(async (input) => {
      if (input.model === "passkey" && input.update["counter"] === 6) await held;
      return write(input);
    });
    try {
      const first = signIn({ auth, ip: address(), counter: 6 });
      await vi.waitFor(async () => {
        expect(await counterOf(userId)).toBe(6);
      });
      expect((await signIn({ auth, ip: address(), counter: 7 })).status).toBe(200);
      release();
      expect((await first).status).toBe(200);
      expect(spy.mock.calls.filter(([c]) => c.model === "passkey")).toHaveLength(2);
    } finally {
      release();
      spy.mockRestore();
    }
    expect(await counterOf(userId)).toBe(7);
    expect((await signIn({ auth, ip: address(), counter: 7 })).status).toBe(401);
    expect((await signIn({ auth, ip: address(), counter: 8 })).status).toBe(200);
  });

  it("the column only rises, whoever writes it, and a lower value is no error", async () => {
    const { userId, auth } = await staffWithPasskey(0);
    const write = (counter: number) =>
      db().update(passkeys).set({ counter }).where(eq(passkeys.credentialID, auth.credentialID));
    for (const [value, stored] of [
      [0, 0],
      [9, 9],
      [4, 9],
      [0, 9],
      [10, 10],
    ] as const) {
      await write(value);
      expect(await counterOf(userId)).toBe(stored);
    }
    // Other columns still change on their own.
    await db().update(passkeys).set({ name: "Renamed" }).where(eq(passkeys.userId, userId));
    expect(await counterOf(userId)).toBe(10);
    const [fn] = await db().execute<{ secdef: boolean; config: string[] | null }>(sql`
      SELECT prosecdef AS secdef, proconfig AS config FROM pg_proc
       WHERE proname = 'passkeys_counter_only_rises'`);
    expect(fn).toEqual({ secdef: false, config: ["search_path=pg_catalog, public, pg_temp"] });
  });

  it("the write itself refuses anything but an increase, 0 → 0 aside", async () => {
    const { auth } = await staffWithPasskey(0);
    const move = (n: number) => advancePasskeyCounter(auth.credentialID, n);
    expect(await move(0)).toBe(true);
    expect(await move(4)).toBe(true);
    expect(await move(4)).toBe(false);
    expect(await move(3)).toBe(false);
    expect(await move(0)).toBe(false);
    expect(await move(5)).toBe(true);
  });
});

describe("[P5-14] passkey sign-in: failures", () => {
  const { lockAfter } = STAFF_LOGIN.secondFactor;

  it("every refused passkey reads the same, a credential nobody has included", async () => {
    const { auth } = await staffWithPasskey(5);
    const stranger = softAuthenticator();
    const cases: Attempt[] = [
      { auth: stranger, ip: address(), counter: 1 }, // unknown credential
      { auth, ip: address(), counter: 6, signedBy: stranger }, // wrong signature
      { auth, ip: address(), counter: 6, uv: false }, // no PIN or biometric
      { auth, ip: address(), counter: 5 }, // counter not moved
    ];
    for (const attempt of cases) {
      const res = await signIn(attempt);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(REFUSED);
    }
    // A used challenge, and a body without a credential id.
    const spent = await prepare({ auth, ip: address(), counter: 6 });
    const again = spent.clone();
    expect((await authRoute.POST(spent)).status).toBe(200);
    const replay = await authRoute.POST(again);
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual(REFUSED);
    const { headers } = await begin(address());
    const empty = await authRoute.POST(
      new Request(`${passkeyRp().origin}/api/auth/passkey/verify-authentication`, {
        method: "POST",
        headers,
        body: JSON.stringify({ response: { id: 7 } }),
      }),
    );
    expect(empty.status).toBe(401);
    expect(await empty.json()).toEqual(REFUSED);
  });

  it("failures count per user and address: that address waits, the owner elsewhere signs in", async () => {
    const { userId, auth } = await staffWithPasskey();
    const wrong = softAuthenticator();
    const theirs = address();
    for (let i = 0; i < lockAfter; i += 1) {
      const res = await signIn({ auth, ip: theirs, counter: 1, signedBy: wrong });
      expect(res.status).toBe(401);
    }
    expect((await signIn({ auth, ip: theirs, counter: 1 })).status).toBe(429);
    await vi.waitFor(async () => {
      expect(await failuresOf(userId)).toBe(lockAfter);
    });
    // One alert, no email: a stranger can't write to the owner this way.
    expect(vi.mocked(securityAlert).mock.calls).toEqual([
      [
        "auth.lockout",
        expect.objectContaining({ reason: "second-factor", scope: "account+ip", account: userId }),
      ],
    ]);
    const mail = await db().select().from(outbox).where(eq(outbox.jobName, "staff-lockout"));
    expect(mail.filter((m) => JSON.stringify(m.payload).includes(userId))).toEqual([]);
    // The owner, from anywhere else: passkey and authenticator code both still open.
    expect((await signIn({ auth, ip: address(), counter: 1 })).status).toBe(200);
    expect((await beginSecondFactor({ ip: address(), userId })).ok).toBe(true);
  });

  it("failures from many addresses never lock the account", async () => {
    const { userId, auth } = await staffWithPasskey();
    const wrong = softAuthenticator();
    for (let i = 0; i < lockAfter + 2; i += 1) {
      expect((await signIn({ auth, ip: address(), counter: 1, signedBy: wrong })).status).toBe(401);
    }
    expect((await signIn({ auth, ip: address(), counter: 1 })).status).toBe(200);
    expect((await beginSecondFactor({ ip: address(), userId })).ok).toBe(true);
  });

  it("a credential nobody has is held back at the same attempt, without an alert", async () => {
    const stranger = softAuthenticator();
    const ip = address();
    for (let i = 0; i < lockAfter; i += 1) {
      expect((await signIn({ auth: stranger, ip, counter: 1 })).status).toBe(401);
    }
    expect((await signIn({ auth: stranger, ip, counter: 1 })).status).toBe(429);
    expect(securityAlert).not.toHaveBeenCalled();
  });

  it("a database error while the counter is written answers 503 and counts nothing against the user", async () => {
    const { userId, auth } = await staffWithPasskey();
    const ip = address();
    // A counter past the column's range: the assertion is right and the UPDATE itself fails.
    for (let i = 0; i < lockAfter + 1; i += 1) {
      const res = await signIn({ auth, ip, counter: 2 ** 31 });
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(await res.json()).toMatchObject({ code: "UNAVAILABLE" });
    }
    expect(await sessionsOf(userId)).toBe(0);
    expect((await signIn({ auth, ip, counter: 1 })).status).toBe(200);
    expect(await failuresOf(userId)).toBe(0);
  });

  it("a passkey that works clears this address's failures", async () => {
    const { auth } = await staffWithPasskey();
    const wrong = softAuthenticator();
    const ip = address();
    for (let i = 0; i < lockAfter - 1; i += 1)
      await signIn({ auth, ip, counter: 1, signedBy: wrong });
    expect((await signIn({ auth, ip, counter: 1 })).status).toBe(200);
    expect((await signIn({ auth, ip, counter: 2, signedBy: wrong })).status).toBe(401);
    expect((await signIn({ auth, ip, counter: 2 })).status).toBe(200);
  });
});
