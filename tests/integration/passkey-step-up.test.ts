import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import {
  LAST_OWNER_PASSKEY_MESSAGE,
  PASSKEY_NAME_MAX,
  PASSKEY_REGISTRATION_INVALID_MESSAGE,
  PASSKEY_STEP_UP_MESSAGE,
} from "@/lib/passkeys";
import { getAuth } from "@/server/auth/auth";
import { passkeyRp } from "@/server/auth/passkey-rp";
import { passkeyStepUpOptions, stepUpWithPasskey } from "@/server/auth/passkey-step-up";
import { listOwnPasskeys, recordPasskeyAdded, removeOwnPasskey } from "@/server/auth/passkeys";
import {
  consumeStepUp,
  type PasskeyStepUpTarget,
  type StepUpTarget,
  storeStepUpGrant,
} from "@/server/auth/step-up";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireAdminRole } from "@/server/authz";
import { loadPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { adminMembers, auditLogs, outbox, passkeys, sessions, users } from "@/server/db/schema";
import { DEMO_OTHER_ACCOUNT_IDS } from "@/server/demo-ids";
import { isAppError } from "@/server/errors";
import { limiterRedis } from "@/server/security/rate-limit";
import { makeActor, makeAdmin, makeShop, makeStaff } from "@/server/testing/factories";
import { createPasswordUser } from "../fixtures/auth";
import { registerSoftPasskey, softAuthenticator } from "../support/webauthn";

/**
 * P5-07 step D (plan row 6; design check HIGH-3, MED-8, MED-10): passkey step-up for every purpose, adding and
 * removing passkeys behind a step-up, and the admin owner's passkey rule. Assertions come from a software
 * authenticator (tests/support/webauthn.ts); the browser ceremony itself is the Chromium E2E.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

/** Each test uses its own IP so the per-IP second-factor allowance never couples tests. */
let ipSeq = 0;
const nextIp = (): string => {
  ipSeq += 1;
  return `198.51.100.${String((ipSeq % 200) + 20)}`;
};

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

async function staffUser(): Promise<string> {
  const user = await createPasswordUser();
  await makeStaff((await makeShop()).id, user.id, "owner");
  return user.id;
}

const exportTarget = (userId: string, sessionId = newId()): StepUpTarget => ({
  sessionId,
  userId,
  filtersHash: newId(),
  purpose: "audit-export",
});

/** Options → the authenticator signs that challenge → the assertion. */
async function assertFor(
  target: StepUpTarget,
  auth: ReturnType<typeof softAuthenticator>,
  counter: number,
  opts: { uv?: boolean } = {},
) {
  const { passkeyOptions } = await passkeyStepUpOptions(target);
  const rp = passkeyRp();
  return auth.assert({
    challenge: passkeyOptions.challenge,
    origin: rp.origin,
    rpID: rp.rpID,
    counter,
    ...opts,
  });
}

describe("[P5-07] passkey step-up verifier (MED-8)", () => {
  it("an assertion on our challenge stores one single-use grant for this session, purpose and target only", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const t = exportTarget(userId);
    const { passkeyOptions } = await passkeyStepUpOptions(t);
    expect(passkeyOptions).toMatchObject({ rpId: passkeyRp().rpID, userVerification: "required" });
    expect(passkeyOptions.allowCredentials?.map((c) => c.id)).toEqual([auth.credentialID]);
    const rp = passkeyRp();
    const assertion = auth.assert({
      challenge: passkeyOptions.challenge,
      origin: rp.origin,
      rpID: rp.rpID,
      counter: 1,
    });
    await stepUpWithPasskey({ target: t, assertion, ip: nextIp() });
    expect(await consumeStepUp({ ...t, sessionId: newId() })).toBe(false);
    expect(await consumeStepUp({ ...t, filtersHash: newId() } as StepUpTarget)).toBe(false);
    expect(await consumeStepUp(t)).toBe(true);
    expect(await consumeStepUp(t)).toBe(false);
  });

  it("the challenge is single-use: the same assertion again is refused", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const t = exportTarget(userId);
    const assertion = await assertFor(t, auth, 1);
    await stepUpWithPasskey({ target: t, assertion, ip: nextIp() });
    expect(await codeOf(() => stepUpWithPasskey({ target: t, assertion, ip: nextIp() }))).toBe(
      "VALIDATION",
    );
  });

  it("a challenge is bound to its session and its target: another session's or target's is refused", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const t = exportTarget(userId);
    const assertion = await assertFor(t, auth, 1);
    const otherSession = { ...t, sessionId: newId() };
    const otherTarget = { ...t, filtersHash: newId() } as StepUpTarget;
    for (const target of [otherSession, otherTarget]) {
      expect(await codeOf(() => stepUpWithPasskey({ target, assertion, ip: nextIp() }))).toBe(
        "VALIDATION",
      );
    }
    expect(await consumeStepUp(otherSession)).toBe(false);
  });

  it("user verification (PIN/biometric) is required", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const t = exportTarget(userId);
    const assertion = await assertFor(t, auth, 1, { uv: false });
    expect(await codeOf(() => stepUpWithPasskey({ target: t, assertion, ip: nextIp() }))).toBe(
      "VALIDATION",
    );
    expect(await consumeStepUp(t)).toBe(false);
  });

  it("another account's passkey never counts (lookup by credential id and user id)", async () => {
    const mine = await staffUser();
    const theirs = await staffUser();
    await registerSoftPasskey(mine, softAuthenticator());
    const stranger = softAuthenticator();
    await registerSoftPasskey(theirs, stranger);
    const t = exportTarget(mine);
    const assertion = await assertFor(t, stranger, 1);
    expect(await codeOf(() => stepUpWithPasskey({ target: t, assertion, ip: nextIp() }))).toBe(
      "VALIDATION",
    );
  });

  it("a counter that goes backwards is refused; 0 → 0 (synced passkeys) passes", async () => {
    const userId = await staffUser();
    const cloned = softAuthenticator();
    await registerSoftPasskey(userId, cloned, 5);
    const t = exportTarget(userId);
    expect(
      await codeOf(async () =>
        stepUpWithPasskey({ target: t, assertion: await assertFor(t, cloned, 3), ip: nextIp() }),
      ),
    ).toBe("VALIDATION");

    const synced = softAuthenticator();
    const syncedUser = await staffUser();
    await registerSoftPasskey(syncedUser, synced, 0);
    const s = exportTarget(syncedUser);
    await stepUpWithPasskey({ target: s, assertion: await assertFor(s, synced, 0), ip: nextIp() });
    expect(await consumeStepUp(s)).toBe(true);
  });

  it("two concurrent assertions with the same counter: exactly one passes (compare-and-set)", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth, 5);
    const a = exportTarget(userId);
    const b = exportTarget(userId);
    const [assertA, assertB] = [await assertFor(a, auth, 6), await assertFor(b, auth, 6)];
    const results = await Promise.all([
      codeOf(() => stepUpWithPasskey({ target: a, assertion: assertA, ip: nextIp() })),
      codeOf(() => stepUpWithPasskey({ target: b, assertion: assertB, ip: nextIp() })),
    ]);
    expect(results.filter((r) => r === undefined)).toHaveLength(1);
    expect(results.filter((r) => r === "VALIDATION")).toHaveLength(1);
    const [row] = await db().select().from(passkeys).where(eq(passkeys.userId, userId));
    expect(row?.counter).toBe(6);
  });

  it("failures count in the shared second-factor guard (with TOTP failures): the user is then held back", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const codes: Array<string | undefined> = [];
    for (let i = 0; i < 7; i += 1) {
      const t = exportTarget(userId);
      codes.push(
        await codeOf(async () =>
          stepUpWithPasskey({
            target: t,
            assertion: await assertFor(t, auth, i + 1, { uv: false }),
            ip: nextIp(),
          }),
        ),
      );
    }
    expect(codes.slice(0, 5)).toEqual(Array(5).fill("VALIDATION"));
    expect(codes.slice(5)).toContain("RATE_LIMITED");
  });

  it("no passkey on the account → FORBIDDEN on the options call", async () => {
    const userId = await staffUser();
    expect(await codeOf(() => passkeyStepUpOptions(exportTarget(userId)))).toBe("FORBIDDEN");
  });

  it("Redis down → UNAVAILABLE (fail closed) for the challenge and the check", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const t = exportTarget(userId);
    const assertion = await assertFor(t, auth, 1);
    const conn = limiterRedis();
    vi.spyOn(conn, "set").mockRejectedValue(new Error("connection refused"));
    vi.spyOn(conn, "getdel").mockRejectedValue(new Error("connection refused"));
    vi.spyOn(conn, "eval").mockRejectedValue(new Error("connection refused"));
    expect(await codeOf(() => passkeyStepUpOptions(t))).toBe("UNAVAILABLE");
    expect(await codeOf(() => stepUpWithPasskey({ target: t, assertion, ip: nextIp() }))).toBe(
      "UNAVAILABLE",
    );
  });

  it("stepUp(): the same action call answers options first, then confirms with the assertion", async () => {
    const userId = await staffUser();
    const auth = softAuthenticator();
    await registerSoftPasskey(userId, auth);
    const t = exportTarget(userId);
    const first = await stepUp({ target: t, proof: { passkey: "options" }, ip: nextIp() });
    if (!("passkeyOptions" in first)) throw new Error("expected options");
    const rp = passkeyRp();
    const assertion = auth.assert({
      challenge: first.passkeyOptions.challenge,
      origin: rp.origin,
      rpID: rp.rpID,
      counter: 1,
    });
    expect(await stepUp({ target: t, proof: { passkey: assertion }, ip: nextIp() })).toEqual({
      confirmed: true,
    });
    expect(await consumeStepUp(t)).toBe(true);
  });
});

const removeTarget = (
  userId: string,
  sessionId: string,
  passkeyId: string,
): PasskeyStepUpTarget => ({
  sessionId,
  userId,
  passkeyTarget: `remove:${passkeyId}`,
  purpose: "passkey-remove",
});

async function changesFor(userId: string) {
  const audits = await db()
    .select({ action: auditLogs.action, entityId: auditLogs.entityId })
    .from(auditLogs)
    .where(eq(auditLogs.actorId, userId));
  const mails = (
    await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.queue, "email"), eq(outbox.jobName, "passkey-changed")))
  ).filter((o) => JSON.stringify(o.payload).includes(userId));
  return { audits, mails: mails.map((m) => m.payload) };
}

describe("[P5-07] adding and removing passkeys (HIGH-3)", () => {
  it("removal needs a passkey-remove grant for that passkey; it writes the audit row and the email", async () => {
    const userId = await staffUser();
    const sessionId = newId();
    const keep = await registerSoftPasskey(userId, softAuthenticator());
    const drop = await registerSoftPasskey(userId, softAuthenticator());
    const ip = nextIp();
    expect(await codeOf(() => removeOwnPasskey({ userId, sessionId, passkeyId: drop, ip }))).toBe(
      "MFA_REQUIRED",
    );
    // A grant for the other passkey doesn't remove this one.
    await storeStepUpGrant(removeTarget(userId, sessionId, keep));
    expect(await codeOf(() => removeOwnPasskey({ userId, sessionId, passkeyId: drop, ip }))).toBe(
      "MFA_REQUIRED",
    );
    expect((await listOwnPasskeys(userId)).map((p) => p.id).sort()).toEqual([keep, drop].sort());

    await storeStepUpGrant(removeTarget(userId, sessionId, drop));
    expect(await removeOwnPasskey({ userId, sessionId, passkeyId: drop, ip })).toEqual({
      removed: true,
      remaining: 1,
    });
    expect((await listOwnPasskeys(userId)).map((p) => p.id)).toEqual([keep]);
    const { audits, mails } = await changesFor(userId);
    expect(audits).toContainEqual({ action: "auth.passkey_removed", entityId: drop });
    expect(mails).toEqual([{ v: 1, data: { userId, change: "removed" } }]);
    // The grant is used up.
    expect(await consumeStepUp(removeTarget(userId, sessionId, drop))).toBe(false);
  });

  it("an admin owner's last passkey is refused (pointer to the 2FA reset); a non-owner may remove their last", async () => {
    const { user: owner } = await makeActor("admin_owner"); // makeAdmin gave it one placeholder passkey
    const sessionId = newId();
    const [only] = await listOwnPasskeys(owner.id);
    if (!only) throw new Error("expected the owner's passkey");
    await storeStepUpGrant(removeTarget(owner.id, sessionId, only.id));
    let message = "";
    try {
      await removeOwnPasskey({ userId: owner.id, sessionId, passkeyId: only.id, ip: nextIp() });
    } catch (err) {
      message = isAppError(err) ? `${err.code}: ${err.message}` : String(err);
    }
    expect(message).toBe(`VALIDATION: ${LAST_OWNER_PASSKEY_MESSAGE}`);
    expect(await listOwnPasskeys(owner.id)).toHaveLength(1);
    // The refusal kept the grant (used up last).
    expect(await consumeStepUp(removeTarget(owner.id, sessionId, only.id))).toBe(true);

    const support = (await makeActor("admin_support")).user.id;
    const last = await registerSoftPasskey(support, softAuthenticator());
    await storeStepUpGrant(removeTarget(support, sessionId, last));
    expect(
      await removeOwnPasskey({ userId: support, sessionId, passkeyId: last, ip: nextIp() }),
    ).toEqual({ removed: true, remaining: 0 });
  });

  it("two concurrent removals of an owner's two passkeys leave one (serialised per user)", async () => {
    const { user: owner } = await makeActor("admin_owner");
    const second = await registerSoftPasskey(owner.id, softAuthenticator());
    const [first] = (await listOwnPasskeys(owner.id)).filter((p) => p.id !== second);
    if (!first) throw new Error("expected two passkeys");
    const sessionId = newId();
    for (const id of [first.id, second])
      await storeStepUpGrant(removeTarget(owner.id, sessionId, id));
    const results = await Promise.all(
      [first.id, second].map((passkeyId) =>
        codeOf(() => removeOwnPasskey({ userId: owner.id, sessionId, passkeyId, ip: nextIp() })),
      ),
    );
    expect(results.sort()).toEqual([undefined, "VALIDATION"].sort());
    expect(await listOwnPasskeys(owner.id)).toHaveLength(1);
  });

  it("another user's passkey can't be removed (NOT_FOUND), whatever grant is held", async () => {
    const mine = await staffUser();
    const theirs = await staffUser();
    const sessionId = newId();
    const theirKey = await registerSoftPasskey(theirs, softAuthenticator());
    await storeStepUpGrant(removeTarget(mine, sessionId, theirKey));
    expect(
      await codeOf(() =>
        removeOwnPasskey({ userId: mine, sessionId, passkeyId: theirKey, ip: nextIp() }),
      ),
    ).toBe("NOT_FOUND");
    expect(await listOwnPasskeys(theirs)).toHaveLength(1);
  });

  it("registration starts only with a passkey-add grant for this session, used up by that start", async () => {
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
    await db().update(sessions).set({ mfaVerified: true }).where(eq(sessions.token, token));
    const [session] = await db().select().from(sessions).where(eq(sessions.token, token));
    if (!session) throw new Error("no session");
    const headers = new Headers({ cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") });
    const start = () =>
      getAuth().handler(
        new Request("http://localhost:3000/api/auth/passkey/generate-register-options", {
          headers,
        }),
      );
    const refused = await start();
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).toContain(PASSKEY_STEP_UP_MESSAGE);
    await storeStepUpGrant({
      sessionId: session.id,
      userId: user.id,
      passkeyTarget: `add:${user.id}`,
      purpose: "passkey-add",
    });
    expect((await start()).status).toBe(200);
    expect((await start()).status).toBe(403);
  });

  it("[P5-07] registration refuses a passkey name over the limit and a new session (review LOW-1)", async () => {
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
    await db().update(sessions).set({ mfaVerified: true }).where(eq(sessions.token, token));
    const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const verify = (body: object) =>
      getAuth().handler(
        new Request("http://localhost:3000/api/auth/passkey/verify-registration", {
          method: "POST",
          headers: new Headers({ cookie, "content-type": "application/json" }),
          body: JSON.stringify({ response: {}, ...body }),
        }),
      );
    for (const body of [{ name: "x".repeat(PASSKEY_NAME_MAX + 1) }, { createSession: true }]) {
      const res = await verify(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain(PASSKEY_REGISTRATION_INVALID_MESSAGE);
    }
    const long = await getAuth().handler(
      new Request(
        `http://localhost:3000/api/auth/passkey/generate-register-options?name=${"y".repeat(PASSKEY_NAME_MAX + 1)}`,
        { headers: new Headers({ cookie }) },
      ),
    );
    expect(long.status).toBe(400);
  });

  it("a new passkey writes its audit row and the email in one go", async () => {
    const userId = await staffUser();
    const passkeyId = await registerSoftPasskey(userId, softAuthenticator());
    await recordPasskeyAdded({ userId, passkeyId, ip: nextIp() });
    const { audits, mails } = await changesFor(userId);
    expect(audits).toContainEqual({ action: "auth.passkey_added", entityId: passkeyId });
    expect(mails).toEqual([{ v: 1, data: { userId, change: "added" } }]);
  });
});

describe("[P5-07] an admin owner without a passkey reaches only enrolment (MED-10)", () => {
  it("the principal carries hasPasskey; actions and route handlers refuse such an owner, other roles pass", async () => {
    const owner = await createPasswordUser();
    await makeAdmin(owner.id, "owner", {}, { passkey: false });
    const p = await loadPrincipal({
      userId: owner.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
      sessionId: newId(),
      clientIp: "203.0.113.7",
    });
    expect(p).toMatchObject({ adminRole: "owner", hasPasskey: false });
    // requireAdminRole is the one gate of admin actions, route handlers (audit export, moderation photo) and SSE.
    expect(await codeOf(() => requireAdminRole(["owner"], p))).toBe("FORBIDDEN");

    await registerSoftPasskey(owner.id, softAuthenticator());
    const enrolled = await loadPrincipal({
      userId: owner.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
      sessionId: newId(),
      clientIp: "203.0.113.7",
    });
    expect(enrolled.hasPasskey).toBe(true);
    await expect(requireAdminRole(["owner"], enrolled)).resolves.toMatchObject({
      userId: owner.id,
    });
  });

  it("[P5-07] T-21: the principal marks only the seeded demo admin owner's id as passkey-exempt (APP_ENV=test)", async () => {
    const owner = await createPasswordUser();
    await makeAdmin(owner.id, "owner", {}, { passkey: false });
    const facts = { mfaVerified: true, sessionCreatedAt: new Date(), sessionId: newId() };
    const other = await loadPrincipal({ userId: owner.id, ...facts, clientIp: "203.0.113.7" });
    expect(other.demoPasskeyExempt).toBe(false);
    expect(await codeOf(() => requireAdminRole(["owner"], other))).toBe("FORBIDDEN");
    const demo = await loadPrincipal({
      userId: DEMO_OTHER_ACCOUNT_IDS.adminOwner,
      ...facts,
      clientIp: "203.0.113.7",
    });
    expect(demo.demoPasskeyExempt).toBe(true);
  });

  it('[P5-07] T-21: requireAdminRole(["owner"]) admits the seeded demo admin owner with no passkey (demo env; staging = test, demo-passkey.test.ts (a))', async () => {
    const demoId = DEMO_OTHER_ACCOUNT_IDS.adminOwner;
    // The demo seed's row, with its fixed id (a worker DB may already hold it from a seed test).
    await db()
      .insert(users)
      .values({
        id: demoId,
        email: "demo-admin-owner@example.test",
        name: "Demo Owner",
        emailVerified: true,
      })
      .onConflictDoNothing();
    await db().insert(adminMembers).values({ userId: demoId, role: "owner" }).onConflictDoNothing();
    await db().delete(passkeys).where(eq(passkeys.userId, demoId));
    const demo = await loadPrincipal({
      userId: demoId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
      sessionId: newId(),
      clientIp: "203.0.113.7",
    });
    expect(demo.hasPasskey).toBe(false);
    expect(demo.adminRole).toBe("owner");
    await expect(requireAdminRole(["owner"], demo)).resolves.toMatchObject({ userId: demoId });
    // MFA still applies to the exempt owner.
    const noMfa = { ...demo, mfaVerified: false };
    expect(await codeOf(() => requireAdminRole(["owner"], noMfa))).toBe("MFA_REQUIRED");
  });
});
