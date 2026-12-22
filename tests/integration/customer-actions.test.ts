import { createHash } from "node:crypto";
import { symmetricEncrypt } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import {
  consumeStepUp,
  stepUpWithTotp,
  type ShopStepUpTarget,
  storeStepUpGrant,
  totpKeyFromStored,
} from "@/server/auth/step-up";
import { hotp, matchTotpStep } from "@/server/auth/totp";
import { runAsPrincipal } from "@/server/authz/principal";
import { loadPrincipal } from "@/server/authz/principal";
import { mintShopScope, type ShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  customerExports,
  ledgerEntries,
  memberNotes,
  outbox,
  phoneReveals,
  pointRequests,
  receipts,
  shopStaff,
  twoFactors,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import {
  runCustomerExportAttempt,
  runCustomerExportJob,
  sweepCustomerExports,
} from "@/server/jobs/customer-export-job";
import { customerExportKey } from "@/server/repos/customer-exports";
import { readMemberNote } from "@/server/repos/customers";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import {
  downloadCustomerExport,
  EXPORT_LIMIT_MESSAGE,
  EXPORTS_PER_DAY,
  issueExportDownload,
  readExportAllowance,
  readExportState,
  requestCustomerExport,
  stepUpForExport,
} from "@/server/services/customer-export";
import { downloadExportRoute, revealPhoneRoute } from "@/server/services/customer-routes";
import {
  listCustomers,
  PHONE_SEARCH_LIMIT,
  REVEAL_LIMITS,
  revealMemberPhone,
  saveMemberNote,
} from "@/server/services/customers";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { cookieHeaderFrom, createPasswordUser, TEST_PASSWORD, totpFromUri } from "../fixtures/auth";
import { chunkedBody } from "../support/chunked-body";

/**
 * P2-03 step B (design check 29 Nov, in the P2-03 brief): the services behind the Customers page. TOTP step-up
 * (our verifier against the library's codes, guard, replay, grant scope), the export request (grant, daily
 * allowance, one open export), the export job (only this shop's active members, only the COMPLIANCE §2 columns,
 * formula guard, keyset batches), the 24 h sweep, the one-time download, the logged phone reveal and its limits,
 * the audited phone search and the team's notes.
 */
const DAY = 86_400_000;
const SWEEP = systemScope("P2-03 tests: customer export sweep");

/** The error a call throws (undefined when it doesn't). */
async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  return undefined;
}

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

async function teamMember(shopId: string, role: "owner" | "staff", over = {}) {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role, over);
  return mintShopScope({ userId: u.id, shopId, role });
}

const PHONE = "+447400123456";

async function member(
  shopId: string,
  name = "Aisha Khan",
  over: Parameters<typeof makeMembership>[2] = {},
  profile: Parameters<typeof makeCustomerProfile>[1] = {},
  phone: string | null = null,
) {
  const user = await makeUser();
  const sealed = phone ? sealField(fieldKeyring(), phone, profilePhoneContext(user.id)) : null;
  const p = await makeCustomerProfile(user.id, {
    fullName: name,
    ...(sealed
      ? {
          phoneEnc: sealed.ciphertext,
          phoneKeyId: sealed.keyId,
          phoneHash: phoneBlindIndex(phone ?? ""),
        }
      : {}),
    ...profile,
  });
  const m = await makeMembership(user.id, shopId, over);
  return { userId: user.id, memberId: p.memberId, membershipId: m.id, shopId };
}

let receiptNo = 0;
async function spend(
  m: { userId: string; membershipId: string; shopId: string },
  pence: number,
  reversed = false,
) {
  const at = new Date(Date.now() - DAY);
  const [r] = await db()
    .insert(pointRequests)
    .values({
      membershipId: m.membershipId,
      userId: m.userId,
      shopId: m.shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(at.getTime() - 60_000),
      status: "approved",
      decidedAt: at,
      decidedBy: newId(),
      amountPence: pence,
      awardGold: Math.max(1, Math.round(pence / 100)),
    })
    .returning({ id: pointRequests.id });
  if (!r) throw new Error("no request");
  receiptNo += 1;
  const [rc] = await db()
    .insert(receipts)
    .values({
      shopId: m.shopId,
      membershipId: m.membershipId,
      requestId: r.id,
      number: 900_000 + receiptNo,
      data: {} as never,
      createdBy: newId(),
    })
    .returning({ id: receipts.id });
  if (!rc) throw new Error("no receipt");
  if (reversed) {
    await db()
      .insert(ledgerEntries)
      .values({
        membershipId: m.membershipId,
        shopId: m.shopId,
        type: "reversal",
        points: -1,
        receiptId: rc.id,
        idempotencyKey: `${rc.id}:reversal`,
      });
  }
}

/** A verified TOTP enrolment stored the way the library stores it (encrypted with the auth secret). */
async function enrolTotp(userId: string, verified = true): Promise<string> {
  const secret = `step-up-secret-${newId()}`;
  await db()
    .insert(twoFactors)
    .values({
      userId,
      secret: await symmetricEncrypt({ key: env().AUTH_SECRET, data: secret }),
      backupCodes: "[]",
      verified,
    });
  return secret;
}

const codeFor = (secret: string, at = Date.now()): string =>
  hotp(Buffer.from(secret, "utf8"), Math.floor(at / 30_000));

const target = (scope: ShopScope, sessionId = newId()): ShopStepUpTarget => ({
  sessionId,
  userId: scope.userId,
  shopId: scope.shopId,
  purpose: "customer-export",
});

/** Each test uses its own IP so the per-IP second-factor allowance never couples tests. */
let ipSeq = 0;
const nextIp = (): string => {
  ipSeq += 1;
  return `198.51.100.${String(ipSeq % 250)}`;
};

describe("[P2-03] step-up: our TOTP verifier", () => {
  it("contract: a code the auth library accepts for an enrolment passes our verifier for the same row", async () => {
    const user = await createPasswordUser();
    const signedIn = await getAuth().api.signInEmail({
      body: { email: user.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    const headers = cookieHeaderFrom(signedIn);
    const enabled = await getAuth().api.enableTwoFactor({
      body: { password: TEST_PASSWORD },
      headers,
    });
    if (enabled.method !== "totp") throw new Error("expected TOTP enrolment");
    const code = totpFromUri(enabled.totpURI);
    // The library itself accepts it (this finishes the enrolment: verified = true).
    await getAuth().api.verifyTOTP({ body: { code }, headers });
    const [row] = await db().select().from(twoFactors).where(eq(twoFactors.userId, user.id));
    expect(row?.verified).toBe(true);
    const key = await totpKeyFromStored(row?.secret ?? "");
    expect(matchTotpStep(key, code, Date.now())).not.toBeNull();
    // And our generator agrees with the authenticator-app code for the URI's secret.
    expect(hotp(key, Math.floor(Date.now() / 30_000))).toBe(totpFromUri(enabled.totpURI));
  });

  it("a right code stores one single-use grant for this session, shop and purpose only", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const secret = await enrolTotp(owner.userId);
    const t = target(owner);
    await stepUpWithTotp({ target: t, code: codeFor(secret), ip: nextIp() });
    expect(await consumeStepUp({ ...t, sessionId: newId() })).toBe(false);
    expect(await consumeStepUp({ ...t, shopId: newId() })).toBe(false);
    expect(await consumeStepUp(t)).toBe(true);
    expect(await consumeStepUp(t)).toBe(false);
  });

  it("the grant expires after 5 minutes", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const t = target(owner);
    await storeStepUpGrant(t);
    const ttl = await limiterRedis().ttl(
      limiterKey(`stepup:${t.sessionId}:${t.userId}:${t.shopId}:${t.purpose}`),
    );
    expect(ttl).toBeGreaterThan(290);
    expect(ttl).toBeLessThanOrEqual(300);
  });

  it("a wrong code is refused and counted; after 5 failures the account is locked even for a right code", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const secret = await enrolTotp(owner.userId);
    const right = codeFor(secret);
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      expect(
        await codeOf(() => stepUpWithTotp({ target: target(owner), code: wrong, ip: nextIp() })),
      ).toBe("VALIDATION");
    }
    const t = target(owner);
    expect(await codeOf(() => stepUpWithTotp({ target: t, code: right, ip: nextIp() }))).toBe(
      "RATE_LIMITED",
    );
    expect(await consumeStepUp(t)).toBe(false);
  });

  it("the same code can't be used twice (replay), even from another session", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const secret = await enrolTotp(owner.userId);
    const code = codeFor(secret);
    await stepUpWithTotp({ target: target(owner), code, ip: nextIp() });
    const second = target(owner);
    expect(await codeOf(() => stepUpWithTotp({ target: second, code, ip: nextIp() }))).toBe(
      "VALIDATION",
    );
    expect(await consumeStepUp(second)).toBe(false);
  });

  it("no authenticator, or an unfinished enrolment: refused, no grant (passkey-only owners can't export)", async () => {
    const shop = await makeShop();
    const none = await teamMember(shop.id, "owner");
    const pending = await teamMember(shop.id, "owner");
    const secret = await enrolTotp(pending.userId, false);
    expect(
      await codeOf(() => stepUpWithTotp({ target: target(none), code: "123456", ip: nextIp() })),
    ).toBe("FORBIDDEN");
    const t = target(pending);
    expect(
      await codeOf(() => stepUpWithTotp({ target: t, code: codeFor(secret), ip: nextIp() })),
    ).toBe("FORBIDDEN");
    expect(await consumeStepUp(t)).toBe(false);
  });

  it("backup codes are not accepted for step-up", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    await enrolTotp(owner.userId);
    expect(
      await codeOf(() =>
        stepUpWithTotp({ target: target(owner), code: "ABCDE-12345", ip: nextIp() }),
      ),
    ).toBe("VALIDATION");
  });
});

const exportsOf = (shopId: string) =>
  db().select().from(customerExports).where(eq(customerExports.shopId, shopId));

describe("[P2-03] export request", () => {
  it("without a step-up grant: REAUTH_REQUIRED and no export row, no job", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    expect(
      await codeOf(() => requestCustomerExport(owner, { sessionId: newId(), ip: nextIp() })),
    ).toBe("REAUTH_REQUIRED");
    expect(
      await codeOf(() => requestCustomerExport(owner, { sessionId: undefined, ip: nextIp() })),
    ).toBe("REAUTH_REQUIRED");
    expect(await exportsOf(shop.id)).toHaveLength(0);
  });

  it("with a grant: one pending export, one job (export id only), one audit row; the grant is used up", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const t = target(owner);
    await storeStepUpGrant(t);
    const res = await requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp() });
    expect(res.status).toBe("queued");
    const rows = await exportsOf(shop.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: res.exportId,
      status: "pending",
      requestedBy: owner.userId,
    });
    const jobs = await db()
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "exports"),
          sql`${outbox.payload}->'data'->>'exportId' = ${res.exportId}`,
        ),
      );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toEqual({ v: 1, data: { exportId: res.exportId } });
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, res.exportId),
          eq(auditLogs.action, "customer.export_requested"),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(await consumeStepUp(t)).toBe(false);
  });

  it("a second request while one is being prepared answers 'already being prepared' and keeps its grant", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const t = target(owner);
    await storeStepUpGrant(t);
    const first = await requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp() });
    await storeStepUpGrant(t);
    const second = await requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp() });
    expect(second).toEqual({ status: "already-preparing", exportId: first.exportId });
    expect(await consumeStepUp(t)).toBe(true);
    expect(await exportsOf(shop.id)).toHaveLength(1);
  });

  it("two requests at once: one export, the other is told it is already being prepared", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const a = target(owner);
    const b = target(owner);
    await storeStepUpGrant(a);
    await storeStepUpGrant(b);
    const results = await Promise.all([
      requestCustomerExport(owner, { sessionId: a.sessionId, ip: nextIp() }),
      requestCustomerExport(owner, { sessionId: b.sessionId, ip: nextIp() }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["already-preparing", "queued"]);
    expect(new Set(results.map((r) => r.exportId)).size).toBe(1);
    expect(await exportsOf(shop.id)).toHaveLength(1);
  });

  it(`at most ${String(EXPORTS_PER_DAY)} exports per shop per 24 hours`, async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    for (let i = 0; i < EXPORTS_PER_DAY; i++) {
      await db()
        .insert(customerExports)
        .values({
          shopId: shop.id,
          requestedBy: owner.userId,
          status: "failed",
          finishedAt: new Date(),
          failure: "timed_out",
          requestedAt: new Date(Date.now() - (i + 1) * 60_000),
        });
    }
    const t = target(owner);
    await storeStepUpGrant(t);
    expect(
      await codeOf(() => requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp() })),
    ).toBe("RATE_LIMITED");
    // A day later the allowance is back.
    expect(
      (
        await requestCustomerExport(owner, {
          sessionId: t.sessionId,
          ip: nextIp(),
          now: new Date(Date.now() + DAY),
        })
      ).status,
    ).toBe("queued");
  });

  it("[P4-10] at the limit the code is refused before it is checked: RATE_LIMITED, no grant, the code still unused (FOLLOWUPS L129)", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const secret = await enrolTotp(owner.userId);
    const now = new Date();
    expect(await readExportAllowance(owner, now)).toEqual({
      left: EXPORTS_PER_DAY,
      preparing: false,
    });
    for (let i = 0; i < EXPORTS_PER_DAY; i++) {
      await db()
        .insert(customerExports)
        .values({
          shopId: shop.id,
          requestedBy: owner.userId,
          status: "failed",
          finishedAt: now,
          failure: "timed_out",
          requestedAt: new Date(now.getTime() - (i + 1) * 60_000),
        });
    }
    expect(await readExportAllowance(owner, now)).toEqual({ left: 0, preparing: false });
    const t = target(owner);
    const code = codeFor(secret);
    const refused = await caught(() =>
      stepUpForExport(owner, { sessionId: t.sessionId, code, ip: nextIp(), now }),
    );
    expect(isAppError(refused) && refused.code).toBe("RATE_LIMITED");
    expect(isAppError(refused) && refused.message).toBe(EXPORT_LIMIT_MESSAGE);
    expect(await consumeStepUp(t)).toBe(false);
    // The same code is still good the moment the allowance is back (it was never checked, so never spent).
    await stepUpForExport(owner, {
      sessionId: t.sessionId,
      code,
      ip: nextIp(),
      now: new Date(now.getTime() + DAY),
    });
    expect(await consumeStepUp(t)).toBe(true);
  });

  it("[P4-10] an export still being prepared at the limit: the code is checked, the request answers 'already being prepared'", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const secret = await enrolTotp(owner.userId);
    const now = new Date();
    for (let i = 0; i < EXPORTS_PER_DAY; i++) {
      await db()
        .insert(customerExports)
        .values({
          shopId: shop.id,
          requestedBy: owner.userId,
          ...(i === 0
            ? { status: "pending" as const }
            : { status: "failed" as const, finishedAt: now, failure: "timed_out" }),
          requestedAt: new Date(now.getTime() - (i + 1) * 60_000),
        });
    }
    expect(await readExportAllowance(owner, now)).toEqual({ left: 0, preparing: true });
    const t = target(owner);
    await stepUpForExport(owner, {
      sessionId: t.sessionId,
      code: codeFor(secret),
      ip: nextIp(),
      now,
    });
    expect(
      (await requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp(), now })).status,
    ).toBe("already-preparing");
  });

  it("staff can't request an export", async () => {
    const shop = await makeShop();
    const staff = await teamMember(shop.id, "staff");
    const t = target(staff);
    await storeStepUpGrant(t);
    expect(
      await codeOf(() => requestCustomerExport(staff, { sessionId: t.sessionId, ip: nextIp() })),
    ).toBe("FORBIDDEN");
  });
});

/** Runs a queued export through the job, as the worker would (the requester's tenant scope). */
async function exportNow(owner: ShopScope, batch?: number) {
  const t = target(owner);
  await storeStepUpGrant(t);
  const req = await requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp() });
  const result = await runCustomerExportJob(
    { exportId: req.exportId },
    owner,
    batch === undefined ? {} : { batch },
  );
  return { exportId: req.exportId, result };
}

async function csvOf(shopId: string, exportId: string): Promise<string> {
  const got = await privateStorage.get(customerExportKey({ id: exportId, shopId }));
  if (!got) throw new Error("no export file");
  return got.body.toString("utf8");
}

describe("[P2-03] export job", () => {
  let shop: Awaited<ReturnType<typeof makeShop>>;
  let owner: ShopScope;
  let csv = "";
  let exportId = "";

  beforeAll(async () => {
    shop = await makeShop();
    const other = await makeShop();
    owner = await teamMember(shop.id, "owner");
    const a = await member(
      shop.id,
      "Aisha Khan",
      { joinedAt: new Date("2026-03-07T10:00:00Z"), purchaseCount: 4 },
      { birthdayDay: 7, birthdayMonth: 11 },
      PHONE,
    );
    await spend(a, 1000);
    await spend(a, 250);
    await spend(a, 9999, true); // reversed: never counted
    await member(shop.id, '=HYPERLINK("http://evil")', {
      joinedAt: new Date("2026-03-08T10:00:00Z"),
    });
    await member(shop.id, "عائشة خان", { joinedAt: new Date("2026-03-09T10:00:00Z") });
    await member(shop.id, "Left Member", {
      joinedAt: new Date("2026-03-10T10:00:00Z"),
      leftAt: new Date("2026-04-01T10:00:00Z"),
    });
    await member(
      shop.id,
      "Erased Person",
      { joinedAt: new Date("2026-03-11T10:00:00Z") },
      {
        erasedAt: new Date(),
      },
    );
    await member(other.id, "Other Shop Customer");
    ({ exportId } = await exportNow(owner));
    csv = await csvOf(shop.id, exportId);
  });

  it("finishes the export: ready, row count, file in the private bucket, one audit row", async () => {
    const [row] = await db().select().from(customerExports).where(eq(customerExports.id, exportId));
    expect(row).toMatchObject({
      status: "ready",
      rowCount: 3,
      fileKey: `exports/${shop.id}/${exportId}.csv`,
    });
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, exportId), eq(auditLogs.action, "customer.export_ready")));
    expect(audits).toHaveLength(1);
  });

  it("contains only this shop's active members (no left, erased or other shop's member)", () => {
    expect(csv).toContain("Aisha Khan");
    expect(csv).toContain("عائشة خان");
    expect(csv).not.toContain("Left Member");
    expect(csv).not.toContain("Erased Person");
    expect(csv).not.toContain("Other Shop Customer");
  });

  it("has only the COMPLIANCE §2 columns (no phone, member ID, email or opt-in) and a BOM + CRLF", () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split("\r\n");
    expect(lines[0]).toBe("Name,Joined,Visits,Last visit,Total spend (£),Birthday");
    expect(lines.at(-1)).toBe("");
    expect(csv).not.toContain("07400");
    expect(csv).not.toContain("+44");
    expect(csv).not.toMatch(/@/);
  });

  it("totals approved spend without reversed receipts, and writes birthdays as day + month", () => {
    const line = csv.split("\r\n").find((l) => l.startsWith("Aisha Khan"));
    expect(line).toBe("Aisha Khan,7 Mar 2026,4,,12.50,7 Nov");
  });

  it("neutralises a name that starts like a formula", () => {
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv).not.toMatch(/(^|\r\n)=HYPERLINK/);
  });

  it("pages through members in keyset batches (same file with batches of 1)", async () => {
    const shop2 = await makeShop();
    const owner2 = await teamMember(shop2.id, "owner");
    const sameTime = new Date("2026-05-01T09:00:00Z");
    for (const n of ["Ann One", "Ben Two", "Cat Three", "Dan Four"]) {
      await member(shop2.id, n, { joinedAt: sameTime });
    }
    await member(shop2.id, "Eve Five", { joinedAt: new Date("2026-05-02T09:00:00Z") });
    const one = await exportNow(owner2, 1);
    expect(one.result).toMatchObject({ rows: 5 });
    const byOne = await csvOf(shop2.id, one.exportId);
    for (const n of ["Ann One", "Ben Two", "Cat Three", "Dan Four", "Eve Five"]) {
      expect(byOne.split(n)).toHaveLength(2);
    }
    expect(byOne.indexOf("Eve Five")).toBeLessThan(byOne.indexOf("Ann One"));
  });

  it("a shop with zero members exports the header only", async () => {
    const empty = await makeShop();
    const o = await teamMember(empty.id, "owner");
    const run = await exportNow(o);
    expect(run.result).toMatchObject({ rows: 0 });
    expect(await csvOf(empty.id, run.exportId)).toBe(
      `${String.fromCharCode(0xfeff)}Name,Joined,Visits,Last visit,Total spend (£),Birthday\r\n`,
    );
  });

  it("fails (audited) when the requester is no longer an active owner when the job runs", async () => {
    const s = await makeShop();
    const o = await teamMember(s.id, "owner");
    const t = target(o);
    await storeStepUpGrant(t);
    const req = await requestCustomerExport(o, { sessionId: t.sessionId, ip: nextIp() });
    // P2-04: a shop keeps an active owner (0042), so another owner takes over before this one leaves.
    await makeStaff(s.id, (await makeUser()).id, "owner");
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, s.id), eq(shopStaff.userId, o.userId)));
    expect(await runCustomerExportJob({ exportId: req.exportId }, o)).toEqual({
      exportId: req.exportId,
      failed: "requester_not_owner",
    });
    const [row] = await db()
      .select()
      .from(customerExports)
      .where(eq(customerExports.id, req.exportId));
    expect(row).toMatchObject({ status: "failed", failure: "requester_not_owner", fileKey: null });
    expect(
      await privateStorage.get(customerExportKey({ id: req.exportId, shopId: s.id })),
    ).toBeNull();
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, req.exportId), eq(auditLogs.action, "customer.export_failed")),
      );
    expect(audits).toHaveLength(1);
  });

  it("refuses a job whose scope isn't the export's requester (another shop's owner)", async () => {
    const s = await makeShop();
    const o = await teamMember(s.id, "owner");
    const intruder = await teamMember((await makeShop()).id, "owner");
    const t = target(o);
    await storeStepUpGrant(t);
    const req = await requestCustomerExport(o, { sessionId: t.sessionId, ip: nextIp() });
    expect(await runCustomerExportJob({ exportId: req.exportId }, intruder)).toMatchObject({
      skipped: "scope-mismatch",
    });
    expect(
      await privateStorage.get(customerExportKey({ id: req.exportId, shopId: s.id })),
    ).toBeNull();
  });

  it("fix-qa-1212 M5: a job that fails on its last attempt leaves the export failed (job_failed, audited); an earlier attempt leaves it pending for the retry", async () => {
    const s = await makeShop();
    const o = await teamMember(s.id, "owner");
    const t = target(o);
    await storeStepUpGrant(t);
    const req = await requestCustomerExport(o, { sessionId: t.sessionId, ip: nextIp() });
    const put = vi.spyOn(privateStorage, "put").mockRejectedValue(new Error("storage down"));
    try {
      const payload = { exportId: req.exportId };
      await expect(
        runCustomerExportAttempt(payload, o, { attemptsMade: 0, opts: { attempts: 3 } }),
      ).rejects.toThrow("storage down");
      const statusOf = async () =>
        (
          await db()
            .select({ status: customerExports.status, failure: customerExports.failure })
            .from(customerExports)
            .where(eq(customerExports.id, req.exportId))
        )[0];
      expect(await statusOf()).toEqual({ status: "pending", failure: null });
      await expect(
        runCustomerExportAttempt(payload, o, { attemptsMade: 2, opts: { attempts: 3 } }),
      ).rejects.toThrow("storage down");
      expect(await statusOf()).toEqual({ status: "failed", failure: "job_failed" });
      const audits = await db()
        .select({ meta: auditLogs.meta })
        .from(auditLogs)
        .where(
          and(eq(auditLogs.entityId, req.exportId), eq(auditLogs.action, "customer.export_failed")),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]?.meta).toMatchObject({ reason: "job_failed", shopId: s.id });
    } finally {
      put.mockRestore();
    }
  });

  it("a second run of a finished export does nothing", async () => {
    expect(await runCustomerExportJob({ exportId }, owner)).toEqual({
      exportId,
      skipped: "not-pending",
    });
  });
});

describe("[P2-03] export download", () => {
  let shop: Awaited<ReturnType<typeof makeShop>>;
  let owner: ShopScope;
  let exportId = "";

  beforeAll(async () => {
    shop = await makeShop();
    owner = await teamMember(shop.id, "owner");
    await member(shop.id, "Download Person");
    ({ exportId } = await exportNow(owner));
  });

  it("a token downloads the file once, stamps the download and audits it", async () => {
    const { token, expiresInSec } = await issueExportDownload(owner, exportId);
    expect(expiresInSec).toBeLessThanOrEqual(15 * 60);
    const key = `${env().REDIS_KEY_PREFIX}export-dl:${createHash("sha256").update(token).digest("hex")}`;
    expect(await limiterRedis().ttl(key)).toBeLessThanOrEqual(15 * 60);
    expect(await limiterRedis().get(`${env().REDIS_KEY_PREFIX}export-dl:${token}`)).toBeNull();
    const file = await downloadCustomerExport(owner, token, nextIp());
    expect(file.body.toString("utf8")).toContain("Download Person");
    expect(file.fileName).toMatch(/^customers-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(await codeOf(() => downloadCustomerExport(owner, token, nextIp()))).toBe("NOT_FOUND");
    const [row] = await db().select().from(customerExports).where(eq(customerExports.id, exportId));
    expect(row?.downloadedAt).not.toBeNull();
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, exportId), eq(auditLogs.action, "customer.export_downloaded")),
      );
    expect(audits.length).toBeGreaterThanOrEqual(1);
  });

  it("a token is bound to its owner and shop: another owner of the shop, or another shop, gets nothing", async () => {
    const coOwner = await teamMember(shop.id, "owner");
    const elsewhere = await teamMember((await makeShop()).id, "owner");
    // Only the owner who requested (and stepped up for) the export gets a token for it.
    expect(await codeOf(() => issueExportDownload(coOwner, exportId))).toBe("NOT_FOUND");
    const t1 = (await issueExportDownload(owner, exportId)).token;
    expect(await codeOf(() => downloadCustomerExport(coOwner, t1, nextIp()))).toBe("NOT_FOUND");
    // The refused try used the token up too.
    expect(await codeOf(() => downloadCustomerExport(owner, t1, nextIp()))).toBe("NOT_FOUND");
    const t2 = (await issueExportDownload(owner, exportId)).token;
    expect(await codeOf(() => downloadCustomerExport(elsewhere, t2, nextIp()))).toBe("NOT_FOUND");
    expect(await codeOf(() => issueExportDownload(elsewhere, exportId))).toBe("NOT_FOUND");
  });

  it("staff can't get a token or download", async () => {
    const staff = await teamMember(shop.id, "staff");
    expect(await codeOf(() => issueExportDownload(staff, exportId))).toBe("FORBIDDEN");
    const t = (await issueExportDownload(owner, exportId)).token;
    expect(await codeOf(() => downloadCustomerExport(staff, t, nextIp()))).toBe("FORBIDDEN");
  });

  it("malformed and unknown tokens are refused", async () => {
    for (const bad of ["", "short", "x".repeat(43), `${"A".repeat(42)}!`]) {
      expect(await codeOf(() => downloadCustomerExport(owner, bad, nextIp()))).toBe("NOT_FOUND");
    }
  });

  it("no token for a pending export", async () => {
    const s = await makeShop();
    const o = await teamMember(s.id, "owner");
    const t = target(o);
    await storeStepUpGrant(t);
    const req = await requestCustomerExport(o, { sessionId: t.sessionId, ip: nextIp() });
    expect(await codeOf(() => issueExportDownload(o, req.exportId))).toBe("NOT_FOUND");
  });

  it("the route streams the CSV as a no-store attachment for a form POST from our origin", async () => {
    const { token } = await issueExportDownload(owner, exportId);
    const principal = await loadPrincipal({
      userId: owner.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const origin = new URL(env().APP_URL).origin;
    const post = (body: string, o = origin) =>
      new Request(`${origin}/api/customers/export`, {
        method: "POST",
        headers: { origin: o, "content-type": "application/x-www-form-urlencoded" },
        body,
      });
    const res = await runAsPrincipal(principal, () =>
      downloadExportRoute(post(new URLSearchParams({ shopId: shop.id, token }).toString())),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="customers-/);
    expect(await res.text()).toContain("Download Person");
    // The same token again: back to the page, "expired".
    const again = await runAsPrincipal(principal, () =>
      downloadExportRoute(post(new URLSearchParams({ shopId: shop.id, token }).toString())),
    );
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toMatch(/\/dashboard\/customers\?export=expired$/);
    // Another site's form: refused before the token is touched.
    const t2 = (await issueExportDownload(owner, exportId)).token;
    const foreign = await runAsPrincipal(principal, () =>
      downloadExportRoute(
        post(
          new URLSearchParams({ shopId: shop.id, token: t2 }).toString(),
          "https://evil.example",
        ),
      ),
    );
    expect(foreign.status).toBe(303);
    expect(foreign.headers.get("location")).toMatch(/export=denied$/);
    expect((await downloadCustomerExport(owner, t2, nextIp())).body.length).toBeGreaterThan(0);
  });
});

describe("[P2-03] export: refusals and failure paths", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A ready export in a shop of its own (the per-shop daily limit never couples the cases). */
  const readyExport = async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    await member(shop.id, "Failure Path Person");
    const { exportId } = await exportNow(owner);
    return { shop, owner, exportId };
  };

  it("export state: the owner sees it (no file key); staff FORBIDDEN; an unknown or another shop's id NOT_FOUND", async () => {
    const { shop, owner, exportId } = await readyExport();
    const state = await readExportState(owner, exportId);
    expect(state).toMatchObject({ exportId, status: "ready", downloadable: true });
    expect(state).not.toHaveProperty("fileKey");
    const staff = await teamMember(shop.id, "staff");
    expect(await codeOf(() => readExportState(staff, exportId))).toBe("FORBIDDEN");
    expect(await codeOf(() => readExportState(owner, newId()))).toBe("NOT_FOUND");
    const elsewhere = await teamMember((await makeShop()).id, "owner");
    expect(await codeOf(() => readExportState(elsewhere, exportId))).toBe("NOT_FOUND");
  });

  it("no session id: REAUTH_REQUIRED before anything is written", async () => {
    const s = await makeShop();
    const o = await teamMember(s.id, "owner");
    expect(
      await codeOf(() => requestCustomerExport(o, { sessionId: undefined, ip: nextIp() })),
    ).toBe("REAUTH_REQUIRED");
    expect(
      await db().select().from(customerExports).where(eq(customerExports.shopId, s.id)),
    ).toEqual([]);
  });

  it("Redis down: no download token is issued, and a download is refused (UNAVAILABLE, fail closed)", async () => {
    const { owner, exportId } = await readyExport();
    vi.spyOn(limiterRedis(), "set").mockRejectedValueOnce(new Error("redis down"));
    expect(await codeOf(() => issueExportDownload(owner, exportId))).toBe("UNAVAILABLE");
    const { token } = await issueExportDownload(owner, exportId);
    vi.spyOn(limiterRedis(), "getdel").mockRejectedValueOnce(new Error("redis down"));
    expect(await codeOf(() => downloadCustomerExport(owner, token, nextIp()))).toBe("UNAVAILABLE");
  });

  it("a row whose stored file key isn't this export's own key is never followed (NOT_FOUND)", async () => {
    const { shop, owner, exportId } = await readyExport();
    const { exportId: other } = await exportNow(owner);
    const { token } = await issueExportDownload(owner, exportId);
    await db()
      .update(customerExports)
      .set({ fileKey: customerExportKey({ id: other, shopId: shop.id }) })
      .where(eq(customerExports.id, exportId));
    expect(await codeOf(() => downloadCustomerExport(owner, token, nextIp()))).toBe("NOT_FOUND");
  });

  it("an export that failed after the token was issued, or whose file is gone: NOT_FOUND, no download stamped", async () => {
    const { shop, owner, exportId: failed } = await readyExport();
    const t1 = (await issueExportDownload(owner, failed)).token;
    await db()
      .update(customerExports)
      .set({ status: "failed", failure: "scope_mismatch", fileKey: null, sweptAt: null })
      .where(eq(customerExports.id, failed));
    expect(await codeOf(() => downloadCustomerExport(owner, t1, nextIp()))).toBe("NOT_FOUND");

    const { exportId: swept } = await exportNow(owner);
    const t2 = (await issueExportDownload(owner, swept)).token;
    await privateStorage.delete(customerExportKey({ id: swept, shopId: shop.id }));
    expect(await codeOf(() => downloadCustomerExport(owner, t2, nextIp()))).toBe("NOT_FOUND");
    const [row] = await db().select().from(customerExports).where(eq(customerExports.id, swept));
    expect(row?.downloadedAt).toBeNull();
  });

  describe("download route refusals", () => {
    const origin = (): string => new URL(env().APP_URL).origin;
    const post = (body: string, headers: Record<string, string> = {}) =>
      new Request(`${origin()}/api/customers/export`, {
        method: "POST",
        headers: {
          origin: origin(),
          "content-type": "application/x-www-form-urlencoded",
          ...headers,
        },
        body,
      });
    const asOwner = async <T>(owner: ShopScope, fn: () => Promise<T>): Promise<T> =>
      runAsPrincipal(
        await loadPrincipal({
          userId: owner.userId,
          mfaVerified: true,
          sessionCreatedAt: new Date(),
        }),
        fn,
      );

    it("no session: 401 JSON, no-store (not a redirect)", async () => {
      const shop = await makeShop();
      const res = await runAsPrincipal(null, () =>
        downloadExportRoute(
          post(new URLSearchParams({ shopId: shop.id, token: "x".repeat(43) }).toString()),
        ),
      );
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "UNAUTHENTICATED",
      );
    });

    it("a body over 1 KiB, declared or not: refused before it is parsed; a bad shop id: back to the page", async () => {
      const shop = await makeShop();
      const owner = await teamMember(shop.id, "owner");
      const big = `shopId=${shop.id}&token=${"A".repeat(2_000)}`;
      const declared = await asOwner(owner, () =>
        downloadExportRoute(post("shopId=x", { "content-length": "5000" })),
      );
      expect(declared.status).toBe(303);
      expect(declared.headers.get("location")).toMatch(/export=denied$/);
      const undeclared = await asOwner(owner, () => downloadExportRoute(post(big)));
      expect(undeclared.status).toBe(303);
      expect(undeclared.headers.get("location")).toMatch(/export=denied$/);
      // [P5-14] Sent in chunks: read only up to the cap (C-231).
      const chunked = chunkedBody(100_000, { prefix: `shopId=${shop.id}&token=` });
      const streamed = await asOwner(owner, () =>
        downloadExportRoute(
          new Request(`${origin()}/api/customers/export`, {
            method: "POST",
            headers: { origin: origin(), "content-type": "application/x-www-form-urlencoded" },
            ...chunked.init,
          }),
        ),
      );
      expect(streamed.headers.get("location")).toMatch(/export=denied$/);
      expect(chunked.sent()).toBeLessThanOrEqual(2 * 1024);
      const badShop = await asOwner(owner, () =>
        downloadExportRoute(post(new URLSearchParams({ shopId: "nope", token: "t" }).toString())),
      );
      expect(badShop.status).toBe(303);
      expect(badShop.headers.get("location")).toMatch(/export=expired$/);
    });

    it("Redis down for the token: back to the page with 'unavailable'", async () => {
      const { shop, owner, exportId } = await readyExport();
      const { token } = await issueExportDownload(owner, exportId);
      vi.spyOn(limiterRedis(), "getdel").mockRejectedValueOnce(new Error("redis down"));
      const res = await asOwner(owner, () =>
        downloadExportRoute(post(new URLSearchParams({ shopId: shop.id, token }).toString())),
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toMatch(/export=unavailable$/);
    });
  });
});

describe("[P2-03] export sweep", () => {
  it("removes files after 24 hours, keeps newer ones, and fails exports whose job never finished", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    await member(shop.id, "Sweep Person");
    const old = await exportNow(owner);
    const fresh = await exportNow(owner);
    const t = target(owner);
    await storeStepUpGrant(t);
    const stuck = await requestCustomerExport(owner, { sessionId: t.sessionId, ip: nextIp() });
    await db()
      .update(customerExports)
      .set({ finishedAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(customerExports.id, old.exportId));
    await db()
      .update(customerExports)
      .set({ requestedAt: new Date(Date.now() - 31 * 60_000) })
      .where(eq(customerExports.id, stuck.exportId));
    const result = await sweepCustomerExports(SWEEP);
    expect(result.swept).toBeGreaterThanOrEqual(1);
    expect(result.timedOut).toBeGreaterThanOrEqual(1);
    const rows = await exportsOf(shop.id);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(old.exportId)).toMatchObject({ status: "ready", fileKey: null });
    expect(byId.get(old.exportId)?.sweptAt).not.toBeNull();
    expect(
      await privateStorage.get(customerExportKey({ id: old.exportId, shopId: shop.id })),
    ).toBeNull();
    expect(byId.get(fresh.exportId)?.fileKey).not.toBeNull();
    expect(byId.get(stuck.exportId)).toMatchObject({ status: "failed", failure: "timed_out" });
    // A swept export can't be downloaded any more.
    expect(await codeOf(() => issueExportDownload(owner, old.exportId))).toBe("NOT_FOUND");
  });
});

describe("[P2-03] phone reveal (service and route)", () => {
  let shop: Awaited<ReturnType<typeof makeShop>>;
  let m: Awaited<ReturnType<typeof member>>;

  beforeAll(async () => {
    shop = await makeShop();
    m = await member(shop.id, "Reveal Person", {}, {}, PHONE);
  });

  const reveals = (memberUserId: string) =>
    db().select().from(phoneReveals).where(eq(phoneReveals.memberUserId, memberUserId));

  it("an owner sees the number and one reveal row is written", async () => {
    const owner = await teamMember(shop.id, "owner");
    const before = (await reveals(m.userId)).length;
    expect(await revealMemberPhone(owner, m.membershipId)).toEqual({
      phoneE164: PHONE,
      display: "+44 7400 123456",
    });
    const rows = await reveals(m.userId);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ shopId: shop.id, revealedBy: owner.userId });
  });

  it("staff without the permission: FORBIDDEN, nothing logged; staff with it: allowed", async () => {
    const staff = await teamMember(shop.id, "staff");
    const allowed = await teamMember(shop.id, "staff", { canRevealPhone: true });
    const before = (await reveals(m.userId)).length;
    expect(await codeOf(() => revealMemberPhone(staff, m.membershipId))).toBe("FORBIDDEN");
    expect(await reveals(m.userId)).toHaveLength(before);
    expect(await revealMemberPhone(allowed, m.membershipId)).toEqual({
      phoneE164: PHONE,
      display: "+44 7400 123456",
    });
  });

  it("another shop's member, a member who left, an erased member: NOT_FOUND, nothing logged", async () => {
    const owner = await teamMember(shop.id, "owner");
    const other = await member((await makeShop()).id, "Elsewhere", {}, {}, PHONE);
    const left = await member(shop.id, "Gone", { leftAt: new Date() }, {}, PHONE);
    const erased = await member(shop.id, "Erased", {}, { erasedAt: new Date() }, PHONE);
    for (const x of [other, left, erased]) {
      expect(await codeOf(() => revealMemberPhone(owner, x.membershipId))).toBe("NOT_FOUND");
      expect(await reveals(x.userId)).toHaveLength(0);
    }
  });

  it("a database error that isn't a permission refusal is passed on, not turned into FORBIDDEN", async () => {
    const owner = await teamMember(shop.id, "owner");
    const err = await revealMemberPhone(owner, "not-a-uuid").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(isAppError(err)).toBe(false);
  });

  it(`at most ${String(REVEAL_LIMITS.member.max)} reveals per team member per hour, misses included`, async () => {
    const owner = await teamMember(shop.id, "owner");
    for (let i = 0; i < REVEAL_LIMITS.member.max; i++) {
      expect(await codeOf(() => revealMemberPhone(owner, newId()))).toBe("NOT_FOUND");
    }
    expect(await codeOf(() => revealMemberPhone(owner, m.membershipId))).toBe("RATE_LIMITED");
  });

  it("staff without the permission are refused before the shop's daily budget is touched", async () => {
    const s = await makeShop();
    const m2 = await member(s.id, "Budget Person", {}, {}, PHONE);
    const staff = await teamMember(s.id, "staff");
    const shopKey = limiterKey(`customers:reveal-shop:${s.id}`);
    for (let i = 0; i < 3; i++) {
      expect(await codeOf(() => revealMemberPhone(staff, m2.membershipId))).toBe("FORBIDDEN");
    }
    expect(await limiterRedis().exists(shopKey)).toBe(0);
    // The owner's reveal is what counts (and proves the key above is the shop counter's).
    const owner = await teamMember(s.id, "owner");
    expect(await revealMemberPhone(owner, m2.membershipId)).toEqual({
      phoneE164: PHONE,
      display: "+44 7400 123456",
    });
    expect(await limiterRedis().exists(shopKey)).toBe(1);
  });

  it(`at most ${String(REVEAL_LIMITS.shop.max)} reveals per shop per day`, async () => {
    const s = await makeShop();
    const owners = await Promise.all(
      Array.from({ length: Math.ceil(REVEAL_LIMITS.shop.max / REVEAL_LIMITS.member.max) + 1 }, () =>
        teamMember(s.id, "owner"),
      ),
    );
    let done = 0;
    for (const o of owners) {
      for (let i = 0; i < REVEAL_LIMITS.member.max && done < REVEAL_LIMITS.shop.max; i++) {
        await codeOf(() => revealMemberPhone(o, newId()));
        done += 1;
      }
    }
    expect(await codeOf(() => revealMemberPhone(owners.at(-1) as ShopScope, newId()))).toBe(
      "RATE_LIMITED",
    );
  });

  it("the route answers no-store, with the number for the owner and with the error for staff", async () => {
    const owner = await teamMember(shop.id, "owner");
    const staff = await teamMember(shop.id, "staff");
    const origin = new URL(env().APP_URL).origin;
    const call = async (scope: ShopScope) =>
      runAsPrincipal(
        await loadPrincipal({
          userId: scope.userId,
          mfaVerified: true,
          sessionCreatedAt: new Date(),
        }),
        () =>
          revealPhoneRoute(
            new Request(`${origin}/api/customers/phone`, {
              method: "POST",
              headers: { origin, "content-type": "application/json" },
              body: JSON.stringify({ shopId: shop.id, membershipId: m.membershipId }),
            }),
          ),
      );
    const ok = await call(owner);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(await ok.json()).toEqual({ data: { phoneE164: PHONE, display: "+44 7400 123456" } });
    const denied = await call(staff);
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("[P2-03] phone search (service)", () => {
  it("every phone search is audited, also one sent with a later-page cursor", async () => {
    const shop = await makeShop();
    const staff = await teamMember(shop.id, "staff");
    await member(shop.id, "Cursor Person", {}, {}, "+447400555777");
    const audited = async () =>
      (
        await db()
          .select()
          .from(auditLogs)
          .where(
            and(eq(auditLogs.actorId, staff.userId), eq(auditLogs.action, "customer.phone_search")),
          )
      ).length;
    await listCustomers(staff, {
      now: new Date(),
      segment: "all",
      sort: "recent",
      q: "07400 555777",
      after: { num: "9000000000000000", id: "ffffffff-ffff-4fff-bfff-ffffffffffff" },
      limit: 25,
      ip: nextIp(),
      phoneCountries: ["GB"],
    });
    expect(await audited()).toBe(1);
  });

  it("finds the member by number, audits the search without the number, and is limited per team member", async () => {
    const shop = await makeShop();
    const staff = await teamMember(shop.id, "staff");
    const m = await member(shop.id, "Search Person", {}, {}, "+447400555666");
    const page = await listCustomers(staff, {
      now: new Date(),
      segment: "all",
      sort: "recent",
      q: "07400 555666",
      after: null,
      limit: 25,
      ip: nextIp(),
      phoneCountries: ["GB"],
    });
    expect(page.rows.map((r) => r.membershipId)).toEqual([m.membershipId]);
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.actorId, staff.userId), eq(auditLogs.action, "customer.phone_search")),
      );
    expect(audits).toHaveLength(1);
    const meta = JSON.stringify(audits[0]?.meta);
    expect(meta).not.toContain("555666");
    expect(meta).not.toContain(phoneBlindIndex("+447400555666"));
    for (let i = 1; i < PHONE_SEARCH_LIMIT.max; i++) {
      await listCustomers(staff, {
        now: new Date(),
        segment: "all",
        sort: "recent",
        q: "07400 555667",
        after: null,
        limit: 25,
        ip: nextIp(),
        phoneCountries: ["GB"],
      });
    }
    expect(
      await codeOf(() =>
        listCustomers(staff, {
          now: new Date(),
          segment: "all",
          sort: "recent",
          q: "07400 555666",
          after: null,
          limit: 25,
          ip: nextIp(),
          phoneCountries: ["GB"],
        }),
      ),
    ).toBe("RATE_LIMITED");
    // A name search isn't limited by it.
    const named = await listCustomers(staff, {
      now: new Date(),
      segment: "all",
      sort: "recent",
      q: "Search",
      after: null,
      limit: 25,
      ip: nextIp(),
      phoneCountries: ["GB"],
    });
    expect(named.rows).toHaveLength(1);
  });

  it("says when the search is too short", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    await member(shop.id, "Al");
    const page = await listCustomers(owner, {
      now: new Date(),
      segment: "all",
      sort: "recent",
      q: "Al",
      after: null,
      limit: 25,
      ip: nextIp(),
      phoneCountries: ["GB"],
    });
    expect(page).toMatchObject({ rows: [], searchTooShort: true });
  });
});

describe("[P2-03] member notes (service)", () => {
  it("owner and staff write the note; it is audited by length only; empty removes it", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const staff = await teamMember(shop.id, "staff");
    const m = await member(shop.id);
    expect(
      await saveMemberNote(owner, { membershipId: m.membershipId, body: "Oat milk", ip: nextIp() }),
    ).toEqual({
      saved: true,
    });
    await saveMemberNote(staff, {
      membershipId: m.membershipId,
      body: "  Oat milk, extra hot  ",
      ip: nextIp(),
    });
    expect(await readMemberNote(owner, m.userId)).toMatchObject({
      body: "Oat milk, extra hot",
      updatedBy: staff.userId,
    });
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, m.membershipId), eq(auditLogs.action, "customer.note_saved")),
      );
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits.map((a) => a.meta))).not.toContain("Oat");
    await saveMemberNote(owner, { membershipId: m.membershipId, body: "   ", ip: nextIp() });
    expect(await readMemberNote(owner, m.userId)).toBeNull();
  });

  it("300 characters (Unicode counted as characters) fit; 301 don't", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const m = await member(shop.id);
    await saveMemberNote(owner, {
      membershipId: m.membershipId,
      body: "é".repeat(300),
      ip: nextIp(),
    });
    expect(
      await codeOf(() =>
        saveMemberNote(owner, {
          membershipId: m.membershipId,
          body: "é".repeat(301),
          ip: nextIp(),
        }),
      ),
    ).toBe("VALIDATION");
  });

  it("another shop's member or an erased member: NOT_FOUND, nothing written", async () => {
    const shop = await makeShop();
    const owner = await teamMember(shop.id, "owner");
    const other = await member((await makeShop()).id);
    const erased = await member(shop.id, "Erased", {}, { erasedAt: new Date() });
    for (const x of [other, erased]) {
      expect(
        await codeOf(() =>
          saveMemberNote(owner, { membershipId: x.membershipId, body: "x", ip: nextIp() }),
        ),
      ).toBe("NOT_FOUND");
      expect(
        await db().select().from(memberNotes).where(eq(memberNotes.memberUserId, x.userId)),
      ).toHaveLength(0);
    }
  });
});
