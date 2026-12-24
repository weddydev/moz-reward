import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { FRAUD_LIMITS } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import {
  scheduleSignInSignal,
  setDeviceTestContext,
  settleDeviceSignals,
  sharedDeviceSignals,
} from "@/server/auth/device-signal";
import { mintCustomerScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { DB_POOL_MAX, testOwnerDb as db } from "@/server/db/client";
import { deviceSignals, fraudFlags, passkeys, sessions, users } from "@/server/db/schema";
import { env } from "@/server/env";
import { AWARD_SAME_DEVICE, checkAward } from "@/server/jobs/fraud-award-check";
import { transaction } from "@/server/repos/_base";
import { approveRequest, ownerApprove } from "@/server/services/approvals";
import { requestPoints } from "@/server/services/point-requests";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import {
  confirmSignInLink,
  cookieHeaderFrom,
  createPasswordUser,
  TEST_PASSWORD,
  testEmail,
  totpFromUri,
} from "../fixtures/auth";
import { firstLink, latestEmailTo } from "../support/mailpit";

/**
 * [P4-08] C-102: hashed device signals that survive sign-out (plan §3 "Device signals", §2 rule 4; design check M2–M4,
 * S2, S3, S5). Captured at sign-in (the auth hook, moz_auth), at approval (the approver) and at a points request (the
 * customer), never on the action's critical path; `award_same_device` reads them through `shared_device_signals`
 * (counts only) instead of the identity layer's sessions.
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HOME_IP = "198.51.100.23";
const SHOP_IP = "203.0.113.9";
const DAY = 86_400_000;
/** Any 32-byte hash (the length is checked separately). */
const ANY_HASH = expect.any(Buffer) as unknown;

const device = (ip: string | null, ua = IPHONE): Headers =>
  new Headers({ "user-agent": ua, ...(ip ? { "x-forwarded-for": ip } : {}) });

/** The approval and request captures read the request's headers; behind Caddy, as on staging. */
const at = (headers: Headers): void => {
  setDeviceTestContext({ trusted: "caddy", headers });
};

afterEach(async () => {
  await settleDeviceSignals();
  setDeviceTestContext(undefined);
});

async function world() {
  const [shop, ownerUser, customerUser] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([makeStaff(shop.id, ownerUser.id, "owner"), makeProgramme(shop.id, 1_000)]);
  const member = await makeMembership(customerUser.id, shop.id);
  const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
  return { shop, member, owner, ownerUser, customerUser };
}

const signalsOf = (userId: string) =>
  db()
    .select({
      browser: deviceSignals.browser,
      fpHash: deviceSignals.fpHash,
      ipHash: deviceSignals.ipHash,
      scopeKind: deviceSignals.scopeKind,
      source: deviceSignals.source,
    })
    .from(deviceSignals)
    .where(eq(deviceSignals.userId, userId));

const flagsFor = (receiptId: string) =>
  db()
    .select()
    .from(fraudFlags)
    .where(and(eq(fraudFlags.entity, "receipt"), eq(fraudFlags.entityId, receiptId)));

/**
 * A sign-in on `headers` (the auth hook's capture), settled. A capture gives up after 200 ms by design (S5), and on a
 * loaded machine this setup hit that bound and left no signal (KI-291): one that timed out is taken again.
 */
async function signIn(userId: string, headers: Headers): Promise<void> {
  setDeviceTestContext({ trusted: "caddy" });
  // A full sign-in: a team member has passed the second factor (a customer has none).
  for (let tries = 1; ; tries++) {
    scheduleSignInSignal(userId, headers, { mfaVerified: true });
    const outcomes = await settleDeviceSignals();
    if (!outcomes.includes("timeout")) return;
    if (tries === 5) throw new Error("the sign-in's device signal timed out five times");
  }
}

/** A staff member with a password and an enrolled authenticator app (no device signal left behind). */
async function enrolledStaff() {
  const user = await createPasswordUser();
  await makeStaff((await makeShop({ status: "active" })).id, user.id, "staff");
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
  await getAuth().api.verifyTOTP({ body: { code: totpFromUri(enabled.totpURI) }, headers });
  await settleDeviceSignals();
  return { user, totpURI: enabled.totpURI };
}

/** The second step of a staff sign-in: the authenticator code with the challenge's cookie, on `device`. */
function verifyTotp(challenge: Response, totpURI: string, device: Headers): Promise<Response> {
  const headers = cookieHeaderFrom(challenge);
  device.forEach((value, key) => {
    headers.set(key, value);
  });
  return getAuth().api.verifyTOTP({
    body: { code: totpFromUri(totpURI) },
    headers,
    asResponse: true,
  });
}

/** Password, then the authenticator code: the full staff sign-in, both steps on `device`. */
async function mfaSignIn(email: string, totpURI: string, device: Headers): Promise<Response> {
  const challenge = await getAuth().api.signInEmail({
    body: { email, password: TEST_PASSWORD },
    headers: device,
    asResponse: true,
  });
  return verifyTotp(challenge, totpURI, device);
}

/** A new customer signs in by an emailed link, opened on `device` (the confirm route's 303). */
async function customerLinkSignIn(device: Headers): Promise<{ res: Response; userId: string }> {
  const email = testEmail("device-customer");
  await getAuth().api.signInMagicLink({
    body: { email, callbackURL: "/wallet" },
    headers: new Headers({ origin: "http://localhost:3000" }),
  });
  const link = firstLink((await latestEmailTo(email)).text);
  if (!link) throw new Error("no sign-in link");
  const res = await confirmSignInLink(link, { headers: Object.fromEntries(device) });
  const [user] = await db().select({ id: users.id }).from(users).where(eq(users.email, email));
  if (!user) throw new Error("the link created no account");
  return { res, userId: user.id };
}

/** While `fn` runs, `role` may not execute `fn_sig` (a forced definer error). */
async function withoutExecute<T>(role: string, fnSig: string, fn: () => Promise<T>): Promise<T> {
  await db().execute(sql.raw(`REVOKE EXECUTE ON FUNCTION public.${fnSig} FROM ${role}`));
  try {
    return await fn();
  } finally {
    await db().execute(sql.raw(`GRANT EXECUTE ON FUNCTION public.${fnSig} TO ${role}`));
  }
}
const RECORD_SIG =
  "device_signal_record(uuid, bytea, bytea, text, device_signal_scope, device_signal_source)";
const SIGN_IN_SIG = "device_signal_record_sign_in(uuid, bytea, bytea, text, device_signal_scope)";

describe("[P4-08] C-102 same device after sign-out", () => {
  it("[P4-08] approver signs into the customer's account, signs out, signs back in as staff and approves → flagged", async () => {
    const w = await world();
    // On the approver's own phone at home: the customer's account first, then (after signing out) their own.
    await signIn(w.customerUser.id, device(HOME_IP));
    await signIn(w.ownerUser.id, device(HOME_IP));
    // Signing out leaves no session behind: the P1-12 session comparison would see nothing.
    await db().delete(sessions).where(eq(sessions.userId, w.customerUser.id));
    expect(
      await db().select().from(sessions).where(eq(sessions.userId, w.customerUser.id)),
    ).toEqual([]);

    at(device(SHOP_IP));
    const { receiptId, requestId } = await approvedVisit(w.member);
    await settleDeviceSignals();

    expect(await checkAward({ receiptId, requestId }, w.owner)).toEqual({
      receiptId,
      flagged: true,
    });
    const [flag] = await flagsFor(receiptId);
    expect(flag).toMatchObject({
      rule: AWARD_SAME_DEVICE,
      severity: "high",
      details: {
        shopId: w.shop.id,
        requestId,
        membershipId: w.member.id,
        signal: "browser+ip",
        party: "approver",
        matches: 1,
        outsideShop: 1,
      },
    });
    // Ids and counts only: no IP, browser, hash or user id in the evidence.
    const details = JSON.stringify(flag?.details);
    for (const secret of [HOME_IP, SHOP_IP, "Safari", w.ownerUser.id, w.customerUser.id]) {
      expect(details).not.toContain(secret);
    }
  });

  it("[P4-08] what each capture stores: browser family, a 32-byte IP hash, no fingerprint (switch off), its source and scope", async () => {
    const w = await world();
    await signIn(w.customerUser.id, device(HOME_IP));
    at(device(SHOP_IP, WINDOWS));
    await approvedVisit(w.member);
    await settleDeviceSignals();

    const customer = await signalsOf(w.customerUser.id);
    expect(customer).toEqual([
      {
        browser: "Safari",
        fpHash: null,
        ipHash: ANY_HASH,
        scopeKind: "customer",
        source: "sign_in",
      },
    ]);
    expect(customer[0]?.ipHash).toHaveLength(32);
    expect(await signalsOf(w.ownerUser.id)).toEqual([
      { browser: "Chrome", fpHash: null, ipHash: ANY_HASH, scopeKind: "team", source: "approval" },
    ]);
  });

  it("[P4-08] a points request records the customer's in-shop signal", async () => {
    const w = await world();
    const customer = mintCustomerScope({ userId: w.customerUser.id });
    at(device(SHOP_IP));
    const result = await transaction(customer, (tx) =>
      requestPoints(customer, { shopId: w.shop.id, idempotencyKey: newId() }, tx),
    );
    expect(result.outcome).toBe("created");
    await settleDeviceSignals();
    expect(await signalsOf(w.customerUser.id)).toEqual([
      {
        browser: "Safari",
        fpHash: null,
        ipHash: ANY_HASH,
        scopeKind: "customer",
        source: "request",
      },
    ]);
  });

  it("[P4-08] a real sign-in records a sign_in signal through the auth hook (moz_auth)", async () => {
    const { user, totpURI } = await enrolledStaff();
    setDeviceTestContext({ trusted: "caddy" });
    const res = await mfaSignIn(user.email, totpURI, device(HOME_IP));
    expect(res.status).toBe(200);
    expect(await settleDeviceSignals()).toContain("recorded");
    // The kind comes from the roles the account holds (a team row here), not from how it signed in.
    expect(await signalsOf(user.id)).toEqual([
      { browser: "Safari", fpHash: null, ipHash: ANY_HASH, scopeKind: "team", source: "sign_in" },
    ]);
  });
});

describe("[P4-08] only a full sign-in records a team member's signal (security review L1)", () => {
  it("[P4-08] a privileged password-only sign-in records nothing; after the second factor it does", async () => {
    const { user, totpURI } = await enrolledStaff();
    setDeviceTestContext({ trusted: "caddy" });
    // The password step alone (the two-factor challenge): a session row comes and goes, no signal.
    const challenge = await getAuth().api.signInEmail({
      body: { email: user.email, password: TEST_PASSWORD },
      headers: device(HOME_IP),
      asResponse: true,
    });
    expect(challenge.status).toBe(200);
    expect(await settleDeviceSignals()).not.toContain("recorded");
    expect(await signalsOf(user.id)).toEqual([]);
    // A staff password on an account with no second factor yet: a password-only session, still no signal.
    const bare = await createPasswordUser();
    await makeStaff((await makeShop({ status: "active" })).id, bare.id, "staff");
    const passwordOnly = await getAuth().api.signInEmail({
      body: { email: bare.email, password: TEST_PASSWORD },
      headers: device(HOME_IP),
      asResponse: true,
    });
    expect(passwordOnly.status).toBe(200);
    expect(await settleDeviceSignals()).not.toContain("recorded");
    expect(await signalsOf(bare.id)).toEqual([]);

    // The code from the authenticator app: the MFA-verified session records the signal.
    await verifyTotp(challenge, totpURI, device(HOME_IP));
    expect(await settleDeviceSignals()).toContain("recorded");
    expect(await signalsOf(user.id)).toEqual([
      { browser: "Safari", fpHash: null, ipHash: ANY_HASH, scopeKind: "team", source: "sign_in" },
    ]);
  });

  it("[P4-08] a customer's email-link sign-in (no second factor) still records its signal", async () => {
    setDeviceTestContext({ trusted: "caddy" });
    const { res, userId } = await customerLinkSignIn(device(HOME_IP));
    expect(res.status).toBe(303);
    expect(await settleDeviceSignals()).toContain("recorded");
    expect(await signalsOf(userId)).toEqual([
      {
        browser: "Safari",
        fpHash: null,
        ipHash: ANY_HASH,
        scopeKind: "customer",
        source: "sign_in",
      },
    ]);
  });
});

/** A software passkey (ES256) for `userId`, stored the way the passkey plugin stores a registered one. */
async function softPasskey(userId: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const coord = (v: string | undefined) => Buffer.from(v ?? "", "base64url");
  // COSE_Key {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}, CBOR by hand.
  const cose = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    coord(jwk.x),
    Buffer.from([0x22, 0x58, 0x20]),
    coord(jwk.y),
  ]);
  const credentialID = randomBytes(16).toString("base64url");
  await db()
    .insert(passkeys)
    .values({
      userId,
      publicKey: cose.toString("base64"),
      credentialID,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      transports: "internal",
      createdAt: new Date(),
    });
  return { privateKey, credentialID };
}

/** A passkey sign-in through the HTTP handler: options (the challenge cookie), then a signed assertion, on `device`. */
async function passkeySignIn(userId: string, device: Headers): Promise<Response> {
  const key = await softPasskey(userId);
  const appUrl = new URL(env().APP_URL);
  const withDevice = (h: Headers) => {
    device.forEach((value, k) => {
      h.set(k, value);
    });
    return h;
  };
  const options = await getAuth().handler(
    new Request(`${appUrl.origin}/api/auth/passkey/generate-authenticate-options`, {
      headers: withDevice(new Headers({ origin: appUrl.origin })),
    }),
  );
  expect(options.status).toBe(200);
  const { challenge } = (await options.json()) as { challenge: string };
  const clientDataJSON = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge, origin: appUrl.origin, crossOrigin: false }),
  );
  const authenticatorData = Buffer.concat([
    createHash("sha256").update(appUrl.hostname).digest(),
    Buffer.from([0x05, 0, 0, 0, 1]), // user present + user verified, counter 1
  ]);
  const signature = sign(
    "sha256",
    Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]),
    key.privateKey,
  );
  const headers = withDevice(cookieHeaderFrom(options));
  headers.set("content-type", "application/json");
  // Through our own route, as the browser does (it reads the body itself, C-231).
  return authRoute.POST(
    new Request(`${appUrl.origin}/api/auth/passkey/verify-authentication`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        response: {
          id: key.credentialID,
          rawId: key.credentialID,
          type: "public-key",
          clientExtensionResults: {},
          response: {
            clientDataJSON: clientDataJSON.toString("base64url"),
            authenticatorData: authenticatorData.toString("base64url"),
            signature: signature.toString("base64url"),
          },
        },
      }),
    }),
  );
}

describe("[P4-09] passkey and password-change sessions (FOLLOWUPS fu-B-p408 security review L3)", () => {
  it("[P4-09] a privileged passkey sign-in (an MFA session) records its sign_in signal", async () => {
    const { user } = await enrolledStaff();
    setDeviceTestContext({ trusted: "caddy" });
    const res = await passkeySignIn(user.id, device(HOME_IP));
    expect(res.status).toBe(200);
    const [session] = await db()
      .select({ mfaVerified: sessions.mfaVerified })
      .from(sessions)
      .where(eq(sessions.userId, user.id))
      .orderBy(desc(sessions.createdAt))
      .limit(1);
    expect(session?.mfaVerified).toBe(true);
    expect(await settleDeviceSignals()).toContain("recorded");
    expect(await signalsOf(user.id)).toEqual([
      { browser: "Safari", fpHash: null, ipHash: ANY_HASH, scopeKind: "team", source: "sign_in" },
    ]);
  });

  it("[P4-09] /change-password's re-issued session (not MFA) records nothing for a team member", async () => {
    const { user, totpURI } = await enrolledStaff();
    setDeviceTestContext({ trusted: "caddy" });
    const signedIn = await mfaSignIn(user.email, totpURI, device(HOME_IP));
    expect(signedIn.status).toBe(200);
    expect(await settleDeviceSignals()).toContain("recorded");
    expect(await signalsOf(user.id)).toHaveLength(1);

    const headers = cookieHeaderFrom(signedIn);
    device(SHOP_IP, WINDOWS).forEach((value, k) => {
      headers.set(k, value);
    });
    headers.set("content-type", "application/json");
    const changed = await getAuth().handler(
      new Request("http://localhost:3000/api/auth/change-password", {
        method: "POST",
        headers,
        body: JSON.stringify({
          currentPassword: TEST_PASSWORD,
          newPassword: `Moz-${randomBytes(12).toString("base64url")}-Fresh`,
          revokeOtherSessions: true,
        }),
      }),
    );
    expect(changed.status).toBe(200);
    const outcomes = await settleDeviceSignals();
    expect(outcomes).toContain("skipped");
    expect(outcomes).not.toContain("recorded");
    expect(await signalsOf(user.id)).toHaveLength(1);
  });
});

describe("[P4-08] capture never blocks or fails the action (S5)", () => {
  it("[P4-08] a forced definer error: the approval and the request still succeed, nothing is recorded", async () => {
    const w = await world();
    at(device(SHOP_IP));
    const approved = await withoutExecute("moz_app", RECORD_SIG, async () => {
      const visit = await approvedVisit(w.member);
      expect(await settleDeviceSignals()).toEqual(["failed"]);
      return visit;
    });
    expect(approved.outcome).toBe("approved");

    const other = await world();
    const customer = mintCustomerScope({ userId: other.customerUser.id });
    const requested = await withoutExecute("moz_app", RECORD_SIG, async () => {
      const r = await transaction(customer, (tx) =>
        requestPoints(customer, { shopId: other.shop.id, idempotencyKey: newId() }, tx),
      );
      expect(await settleDeviceSignals()).toEqual(["failed"]);
      return r;
    });
    expect(requested.outcome).toBe("created");
    expect(await signalsOf(w.ownerUser.id)).toEqual([]);
    expect(await signalsOf(other.customerUser.id)).toEqual([]);
  });

  it("[P4-08] a forced definer error at sign-in: the sign-in still succeeds", async () => {
    setDeviceTestContext({ trusted: "caddy" });
    const { res, userId } = await withoutExecute("moz_auth", SIGN_IN_SIG, async () => {
      const r = await customerLinkSignIn(device(HOME_IP));
      expect(await settleDeviceSignals()).toEqual(["failed"]);
      return r;
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).not.toContain("expired");
    expect(await signalsOf(userId)).toEqual([]);
  });

  it("[P4-08] a slow definer: the approval returns at once, the capture gives up after its timeout", async () => {
    const w = await world();
    at(device(SHOP_IP));
    // Another connection holds the definer's per-user lock, so the approver's capture waits on it.
    await db().transaction(async (blocker) => {
      await blocker.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`device_signals:${w.ownerUser.id}`}, 0))`,
      );
      const started = Date.now();
      const approved = await approvedVisit(w.member);
      expect(approved.outcome).toBe("approved");
      expect(await settleDeviceSignals()).toEqual(["timeout"]);
      expect(Date.now() - started).toBeLessThan(5_000);
    });
    expect(await signalsOf(w.ownerUser.id)).toEqual([]);
  });

  it("[P5-14] as many sign-ins at one moment as the auth pool has connections: every one is recorded, none waits for another", async () => {
    const connections = DB_POOL_MAX.test.auth ?? 0;
    expect(connections).toBeGreaterThan(1);
    const people = await Promise.all(Array.from({ length: connections }, () => makeUser()));
    setDeviceTestContext({ trusted: "caddy" });
    for (const { id } of people) scheduleSignInSignal(id, device(HOME_IP), { mfaVerified: true });
    expect(await settleDeviceSignals()).toEqual(people.map(() => "recorded"));
  });

  it("[P4-08] no headers to read (a script, a job): nothing is captured and nothing fails", async () => {
    const w = await world();
    setDeviceTestContext(undefined);
    await approvedVisit(w.member);
    scheduleSignInSignal(w.customerUser.id, null, { mfaVerified: false });
    expect(await settleDeviceSignals()).toEqual([]);
    expect(await signalsOf(w.ownerUser.id)).toEqual([]);
    expect(await signalsOf(w.customerUser.id)).toEqual([]);
  });
});

describe("[P4-08] rule 4 on shared device signals (C-102, S2, M4)", () => {
  const DEVICE_SCOPE = systemScope("test: shared device keys as moz_worker");

  it("[P4-08] only in-shop captures shared (shop Wi-Fi): flagged medium, not high", async () => {
    const w = await world();
    const customer = mintCustomerScope({ userId: w.customerUser.id });
    at(device(SHOP_IP));
    const req = await transaction(customer, (tx) =>
      requestPoints(customer, { shopId: w.shop.id, idempotencyKey: newId() }, tx),
    );
    const approved = await transaction(w.owner, (tx) =>
      approveRequest(w.owner, { requestId: req.requestId, amountPence: 450, items: null }, tx),
    );
    if (approved.outcome !== "approved") throw new Error(approved.outcome);
    await settleDeviceSignals();

    expect(await sharedDeviceSignals(DEVICE_SCOPE, w.ownerUser.id, w.customerUser.id)).toEqual({
      shared: 1,
      outsideShop: 0,
    });
    await checkAward({ receiptId: approved.receiptId, requestId: req.requestId }, w.owner);
    expect((await flagsFor(approved.receiptId))[0]).toMatchObject({
      severity: "medium",
      details: { matches: 1, outsideShop: 0 },
    });
  });

  it.each<[string, () => Headers, () => Headers]>([
    ["a different IP", () => device(HOME_IP), () => device(SHOP_IP)],
    ["a different browser", () => device(HOME_IP), () => device(HOME_IP, WINDOWS)],
    ["no client IP on either side (M4)", () => device(null), () => device(null)],
  ])("[P4-08] no flag for %s", async (_label, customerDevice, approverDevice) => {
    const w = await world();
    await signIn(w.customerUser.id, customerDevice());
    await signIn(w.ownerUser.id, approverDevice());
    setDeviceTestContext(undefined);
    const { receiptId, requestId } = await approvedVisit(w.member);
    expect(await checkAward({ receiptId, requestId }, w.owner)).toEqual({
      receiptId,
      flagged: false,
    });
    expect(await flagsFor(receiptId)).toEqual([]);
  });

  it("[P5-14] two overlapping approvals: the one that began first writes last, and last seen stays", async () => {
    const { ownerUser, owner } = await world();
    const record = sql`SELECT public.device_signal_record(${ownerUser.id}::uuid, NULL, ${randomBytes(32)}, 'Safari',
      'team'::device_signal_scope, 'approval'::device_signal_source) AS ok`;
    const seen = () =>
      db()
        .select({ first: deviceSignals.firstSeenAt, last: deviceSignals.lastSeenAt })
        .from(deviceSignals)
        .where(eq(deviceSignals.userId, ownerUser.id));
    // now() is the transaction's start: the earlier transaction stores nothing until the later one is done.
    const earlierWritesLast = () =>
      transaction(owner, async (earlier) => {
        await earlier.execute(sql`SELECT now(), pg_sleep(0.02)`);
        await transaction(owner, (later) => later.execute(record));
        const rows = await seen();
        await earlier.execute(record);
        return rows;
      });
    const created = await earlierWritesLast();
    expect(created).toHaveLength(1);
    expect(await seen()).toEqual(created);
    // The row exists already: an earlier time never moves it back either.
    const moved = await earlierWritesLast();
    expect(moved[0]!.last.getTime()).toBeGreaterThan(created[0]!.last.getTime());
    expect(await seen()).toEqual(moved);
  });

  it("[P4-08] a NULL-IP signal is stored but never matches another NULL-IP signal", async () => {
    const w = await world();
    await signIn(w.customerUser.id, device(null));
    await signIn(w.ownerUser.id, device(null));
    expect((await signalsOf(w.customerUser.id))[0]?.ipHash).toBeNull();
    expect(await sharedDeviceSignals(DEVICE_SCOPE, w.ownerUser.id, w.customerUser.id)).toEqual({
      shared: 0,
      outsideShop: 0,
    });
  });

  it("[P4-08] a signal last seen 89 days ago still counts, 91 days ago doesn't (90-day window)", async () => {
    const w = await world();
    await signIn(w.customerUser.id, device(HOME_IP));
    await signIn(w.ownerUser.id, device(HOME_IP));
    const age = async (days: number): Promise<void> => {
      const at = new Date(Date.now() - days * DAY);
      await db()
        .update(deviceSignals)
        .set({ firstSeenAt: at, lastSeenAt: at })
        .where(eq(deviceSignals.userId, w.customerUser.id));
    };
    await age(89);
    expect(
      (await sharedDeviceSignals(DEVICE_SCOPE, w.ownerUser.id, w.customerUser.id)).shared,
    ).toBe(1);
    await age(91);
    expect(
      (await sharedDeviceSignals(DEVICE_SCOPE, w.ownerUser.id, w.customerUser.id)).shared,
    ).toBe(0);
  });

  it("[P4-08] an award routed to the owner checks the staff member who routed it, on signals", async () => {
    const w = await world();
    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff", { perAwardLimit: 1 });
    await signIn(w.customerUser.id, device(HOME_IP));
    await signIn(staffUser.id, device(HOME_IP));
    await signIn(w.ownerUser.id, device(SHOP_IP, WINDOWS));
    setDeviceTestContext(undefined);
    const staff = mintShopScope({ userId: staffUser.id, shopId: w.shop.id, role: "staff" });
    const req = await transaction(mintCustomerScope({ userId: w.customerUser.id }), (tx) =>
      requestPoints(
        mintCustomerScope({ userId: w.customerUser.id }),
        { shopId: w.shop.id, idempotencyKey: newId() },
        tx,
      ),
    );
    const routed = await transaction(staff, (tx) =>
      approveRequest(staff, { requestId: req.requestId, amountPence: 5_000, items: null }, tx),
    );
    expect(routed.outcome).toBe("awaiting_owner");
    const approved = await transaction(w.owner, (tx) =>
      ownerApprove(w.owner, { requestId: req.requestId }, tx),
    );
    if (approved.outcome !== "approved") throw new Error(approved.outcome);
    expect(
      await checkAward({ receiptId: approved.receiptId, requestId: req.requestId }, w.owner),
    ).toEqual({ receiptId: approved.receiptId, flagged: true });
    expect((await flagsFor(approved.receiptId))[0]?.details).toMatchObject({
      party: "router",
      matches: 1,
      outsideShop: 1,
    });
  });
});

describe("[P4-08] device lookback: the SQL window is the documented constant (P4-C close code review L3)", () => {
  it("[P4-08] shared_device_signals and device_accounts_seen look back FRAUD_LIMITS.deviceLookbackDays, fixed in the function", async () => {
    const src = async (fn: string) => {
      const [row] = await db().execute<{ src: string }>(
        sql`SELECT p.prosrc AS src FROM pg_proc p WHERE p.oid = ${fn}::regprocedure`,
      );
      return row?.src ?? "";
    };
    expect(FRAUD_LIMITS.deviceLookbackDays).toBe(90);
    const window = `interval '${String(FRAUD_LIMITS.deviceLookbackDays)} days'`;
    // Both sides of the shared-device join are bounded by the same window, and no other interval appears.
    expect(
      (await src("public.shared_device_signals(uuid, uuid)")).match(/interval '\d+ days'/g),
    ).toEqual([window, window]);
    // Rule 6 never reads further back than the signals the lookback keeps.
    expect(
      (await src("public.device_accounts_seen(text, text, bytea, bytea, timestamptz)")).match(
        /interval '\d+ days'/g,
      ),
    ).toEqual([window]);
  });
});
