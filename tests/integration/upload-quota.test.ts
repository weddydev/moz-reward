import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as issueListingRoute } from "@/app/api/market/uploads/route";
import { newId } from "@/lib/id";
import { MAX_UPLOAD_BYTES } from "@/lib/uploads";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type CustomerScope, mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  marketplaceSuspensions,
  moderationActions,
  moderationItems,
  uploads,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { isInsideTransaction, transaction } from "@/server/repos/_base";
import type * as RateLimitModule from "@/server/security/rate-limit";
import type * as UploadQuotaModule from "@/server/security/upload-quota";
import {
  reserveUploadQuota,
  secondsToLondonMidnight,
  UPLOAD_QUOTA,
  UploadQuotaUnavailable,
  uploadQuotaKey,
} from "@/server/security/upload-quota";
import {
  issueListingUpload,
  issueUpload,
  LISTING_UPLOAD_ACCOUNT,
  LISTING_UPLOAD_ADULT,
  LISTING_UPLOAD_SUSPENDED,
  OPEN_UPLOADS_MAX,
  UPLOAD_QUOTA_REACHED,
  UPLOAD_QUOTA_UNAVAILABLE,
} from "@/server/services/uploads";
import { makeCustomerProfile, makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { clearOfUkMidnight } from "../support/uk-clock";

/**
 * [P4-02] A customer's daily upload quota (SECURITY §6 "Upload URL requests"; DECISIONS 11 Dec): files and bytes per
 * account per London day, counted atomically in Redis when `/api/market/uploads` issues the URL, refused before any
 * row or URL exists (429 + Retry-After to London midnight), fails closed (503) when Redis is down. C-214: the same
 * issue refuses admin-blocked, erased and not-18+-confirmed accounts. Shop staff uploads keep the shop's limits.
 */

// The quota's Redis connection can be swapped for one that refuses connections (the route's own limiter keeps its
// own `ratelimit` connection, so only the quota fails).
const faults = vi.hoisted(() => ({ down: null as Redis | null }));
vi.mock("@/server/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof RateLimitModule>();
  return { ...actual, limiterRedis: () => faults.down ?? actual.limiterRedis() };
});

// Records whether each quota reservation ran inside a database transaction (FOLLOWUPS P4-A close C8: the Redis
// call is reserved before the issue transaction opens, as listings.ts keeps network calls out of transactions).
const quotaCalls = vi.hoisted(() => ({ insideTx: [] as boolean[] }));
vi.mock("@/server/security/upload-quota", async (importOriginal) => {
  const actual = await importOriginal<typeof UploadQuotaModule>();
  const base = await import("@/server/repos/_base");
  return {
    ...actual,
    reserveUploadQuota: (...args: Parameters<typeof actual.reserveUploadQuota>) => {
      quotaCalls.insideTx.push(base.isInsideTransaction());
      return actual.reserveUploadQuota(...args);
    },
  };
});

const dead = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  maxRetriesPerRequest: 0,
  enableOfflineQueue: false,
  retryStrategy: () => null,
});
let redis: Redis;

beforeAll(async () => {
  // Rows and the quota key are read on "today" (Date.now()); keep clear of UK midnight while the file runs (KI-349).
  await clearOfUkMidnight();
  const actual = await vi.importActual<typeof RateLimitModule>("@/server/security/rate-limit");
  redis = actual.limiterRedis();
  vi.stubEnv("FLAG_MARKETPLACE", "true");
}, 150_000);
afterEach(() => {
  faults.down = null;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  dead.disconnect();
  const actual = await vi.importActual<typeof RateLimitModule>("@/server/security/rate-limit");
  await actual.closeLimiter();
});

const MB = 1024 * 1024;
const at = (iso: string): number => Date.parse(iso);

async function adultCustomer(): Promise<{ id: string; scope: CustomerScope }> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

const issue = (scope: CustomerScope, size = 2 * MB) =>
  issueListingUpload(scope, { contentType: "image/jpeg", size });

async function refusal(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  if (!isAppError(err)) throw new Error(`expected an AppError, got ${String(err)}`);
  return err;
}

/** Sets today's counters for `userId` (files, bytes), as if those uploads had been issued already. */
async function used(userId: string, files: number, bytes: number): Promise<void> {
  await redis.hset(uploadQuotaKey(userId, Date.now()), { f: files, b: bytes });
}

async function today(userId: string): Promise<{ files: number; bytes: number } | null> {
  const h = await redis.hgetall(uploadQuotaKey(userId, Date.now()));
  return h.f === undefined ? null : { files: Number(h.f), bytes: Number(h.b) };
}

const rowsOf = async (userId: string) =>
  db().select({ id: uploads.id }).from(uploads).where(eq(uploads.ownerUserId, userId));

const origin = (): string => new URL(env().APP_URL).origin;
const asUser = (userId: string) =>
  loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });
const postIssue = async (userId: string, body: unknown): Promise<Response> =>
  runAsPrincipal(await asUser(userId), () =>
    issueListingRoute(
      new Request(`${origin()}/api/market/uploads`, {
        method: "POST",
        headers: { origin: origin(), "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  );

describe("[P4-02] the quota's values and counting", () => {
  it("[P4-02] the quota is at least 3 new listings' photos (15 files, 120 MB) per London day", () => {
    expect(UPLOAD_QUOTA.files).toBeGreaterThanOrEqual(15);
    expect(UPLOAD_QUOTA.bytes).toBeGreaterThanOrEqual(120 * MB);
    expect(UPLOAD_QUOTA.files).toBe(30);
    expect(UPLOAD_QUOTA.bytes).toBe(180 * MB);
    // The key outlives the longest (25 h) day.
    expect(UPLOAD_QUOTA.keyTtlSec).toBeGreaterThanOrEqual(48 * 60 * 60);
  });

  it("[P4-02] files: the one after the quota is refused and a refusal adds nothing", async () => {
    const userId = (await makeUser()).id;
    const quota = { files: 3, bytes: 100 * MB };
    for (let i = 1; i <= 3; i++)
      expect(await reserveUploadQuota({ userId, size: MB, quota })).toEqual({
        kind: "ok",
        files: i,
        bytes: i * MB,
      });
    const over = await reserveUploadQuota({ userId, size: MB, quota });
    expect(over).toMatchObject({ kind: "over", reason: "files" });
    expect(await today(userId)).toEqual({ files: 3, bytes: 3 * MB });
  });

  it("[P4-02] bytes: a declared size that would cross the byte quota is refused; exactly reaching it is not", async () => {
    const userId = (await makeUser()).id;
    const quota = { files: 10, bytes: 1000 };
    expect(await reserveUploadQuota({ userId, size: 600, quota })).toMatchObject({ kind: "ok" });
    expect(await reserveUploadQuota({ userId, size: 401, quota })).toMatchObject({
      kind: "over",
      reason: "bytes",
    });
    expect(await reserveUploadQuota({ userId, size: 400, quota })).toEqual({
      kind: "ok",
      files: 2,
      bytes: 1000,
    });
    expect(await reserveUploadQuota({ userId, size: 1, quota })).toMatchObject({
      kind: "over",
      reason: "bytes",
    });
  });

  it("[P4-02] the day's key is the account and the London date, kept at least 48 h", async () => {
    const userId = (await makeUser()).id;
    const now = at("2027-06-15T23:30:00Z"); // 00:30 BST on 16 Jun
    await reserveUploadQuota({ userId, size: 10, now });
    const key = uploadQuotaKey(userId, now);
    expect(key.endsWith(`uq:user:${userId}:2027-06-16`)).toBe(true);
    expect(await redis.pttl(key)).toBeGreaterThan(47 * 60 * 60 * 1000);
    await redis.del(key);
  });
});

describe("[P4-02] the quota resets at UK midnight (DST days included)", () => {
  const ONE = { files: 1, bytes: 100 * MB };
  const cases: [string, string, string][] = [
    // [name, 23:59:59 on day X (UTC), 00:00:00 on day X+1 (UTC)]
    ["an ordinary winter day (GMT)", "2027-01-12T23:59:59Z", "2027-01-13T00:00:00Z"],
    ["the eve of the spring change (GMT)", "2027-03-27T23:59:59Z", "2027-03-28T00:00:00Z"],
    ["the spring change day (ends in BST)", "2027-03-28T22:59:59Z", "2027-03-28T23:00:00Z"],
    ["the eve of the autumn change (BST)", "2027-10-30T22:59:59Z", "2027-10-30T23:00:00Z"],
    ["the autumn change day (ends in GMT)", "2027-10-31T23:59:59Z", "2027-11-01T00:00:00Z"],
  ];
  for (const [name, last, first] of cases) {
    it(`[P4-02] ${name}: 23:59:59 counts on that day, 00:00:00 on the next`, async () => {
      const userId = (await makeUser()).id;
      expect(
        await reserveUploadQuota({ userId, size: 1, now: at(last), quota: ONE }),
      ).toMatchObject({ kind: "ok" });
      // Same UK day, one second earlier: already used up; Retry-After is the one second left.
      expect(
        await reserveUploadQuota({ userId, size: 1, now: at(last) - 1000, quota: ONE }),
      ).toEqual({ kind: "over", reason: "files", retryAfterSec: 2 });
      expect(
        await reserveUploadQuota({ userId, size: 1, now: at(first), quota: ONE }),
      ).toMatchObject({ kind: "ok" });
      await redis.del(uploadQuotaKey(userId, at(last)), uploadQuotaKey(userId, at(first)));
    });
  }

  it("[P4-02] Retry-After runs to the next London midnight: 23 h on the spring change day, 25 h on the autumn one", () => {
    expect(secondsToLondonMidnight(at("2027-03-28T00:00:00Z"))).toBe(23 * 3600);
    expect(secondsToLondonMidnight(at("2027-10-30T23:00:00Z"))).toBe(25 * 3600);
    expect(secondsToLondonMidnight(at("2027-01-12T12:00:00Z"))).toBe(12 * 3600);
    expect(secondsToLondonMidnight(at("2027-06-15T22:59:59.500Z"))).toBe(1);
  });
});

describe("[P4-02] issuing a listing photo URL under the quota", () => {
  it("[P4-02] at the quota the issue is refused before any row or URL: RATE_LIMITED with Retry-After to midnight", async () => {
    const s = await adultCustomer();
    await used(s.id, UPLOAD_QUOTA.files, 10 * MB);
    // The bound is taken before the call: the server counts down from a later moment and rounds up, so a bound
    // taken after the answer can be one second lower than its Retry-After (KI-363).
    const before = Date.now();
    const err = await refusal(issue(s.scope));
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.message).toBe(UPLOAD_QUOTA_REACHED);
    expect(err.retryAfterSec).toBeGreaterThan(0);
    expect(err.retryAfterSec).toBeLessThanOrEqual(secondsToLondonMidnight(before));
    expect(await rowsOf(s.id)).toHaveLength(0);
    expect(await today(s.id)).toEqual({ files: UPLOAD_QUOTA.files, bytes: 10 * MB });
  });

  it("[P4-02] the route answers 429 with Retry-After and the friendly words, and issues nothing", async () => {
    const s = await adultCustomer();
    await used(s.id, UPLOAD_QUOTA.files, 0);
    const before = Date.now(); // KI-363: the bound comes from before the request
    const res = await postIssue(s.id, { contentType: "image/jpeg", size: MB });
    expect(res.status).toBe(429);
    const retry = Number(res.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(secondsToLondonMidnight(before));
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      UPLOAD_QUOTA_REACHED,
    );
    expect(await rowsOf(s.id)).toHaveLength(0);
  });

  it("[P4-02] bytes through the service: a size that would cross 180 MB is refused, one that reaches it is issued", async () => {
    const s = await adultCustomer();
    await used(s.id, 5, UPLOAD_QUOTA.bytes - 1000);
    expect((await refusal(issue(s.scope, 1001))).code).toBe("RATE_LIMITED");
    expect(await rowsOf(s.id)).toHaveLength(0);
    await issue(s.scope, 1000);
    expect(await rowsOf(s.id)).toHaveLength(1);
    expect(await today(s.id)).toEqual({ files: 6, bytes: UPLOAD_QUOTA.bytes });
  });

  it("[P4-02] 20 parallel requests with room for 3 → exactly 3 URLs (one counter for every device)", async () => {
    const s = await adultCustomer();
    await used(s.id, UPLOAD_QUOTA.files - 3, 0);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => issue(s.scope)));
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.flatMap((r) =>
      r.status === "rejected" && isAppError(r.reason) ? [r.reason.code] : [],
    );
    expect(ok).toHaveLength(3);
    expect(refused).toEqual(Array.from({ length: 17 }, () => "RATE_LIMITED"));
    expect(await rowsOf(s.id)).toHaveLength(3);
    expect(await today(s.id)).toEqual({ files: UPLOAD_QUOTA.files, bytes: 3 * 2 * MB });
  });

  it("[P4-02] a URL issued and never used still counts (the declared size)", async () => {
    const s = await adultCustomer();
    await issue(s.scope, 3 * MB);
    expect(await today(s.id)).toEqual({ files: 1, bytes: 3 * MB });
  });

  it("[P4-02] Redis unreachable → refused, 503 with Retry-After, no row and no URL (fails closed)", async () => {
    const s = await adultCustomer();
    faults.down = dead;
    const err = await refusal(issue(s.scope));
    expect(err.code).toBe("UNAVAILABLE");
    expect(err.message).toBe(UPLOAD_QUOTA_UNAVAILABLE);
    const res = await postIssue(s.id, { contentType: "image/jpeg", size: MB });
    expect(res.status).toBe(503);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await rowsOf(s.id)).toHaveLength(0);
    await expect(reserveUploadQuota({ userId: s.id, size: 1, redis: dead })).rejects.toBeInstanceOf(
      UploadQuotaUnavailable,
    );
  });

  it("[P4-02] refused by the P2-05 rules first and not counted: size 0, over 8 MB, a type outside JPEG/PNG/WebP/HEIC", async () => {
    const s = await adultCustomer();
    for (const body of [
      { contentType: "image/jpeg", size: 0 },
      { contentType: "image/jpeg", size: MAX_UPLOAD_BYTES + 1 },
      { contentType: "image/gif", size: MB },
      { contentType: "image/svg+xml", size: MB },
    ]) {
      const res = await postIssue(s.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await today(s.id)).toBeNull();
    expect(await rowsOf(s.id)).toHaveLength(0);
  });
});

describe("[P4-02] C-214: who may get a listing photo URL", () => {
  it("[P4-02] an account that isn't 18+-confirmed is refused and nothing is counted", async () => {
    const u = await makeUser();
    await makeCustomerProfile(u.id);
    const err = await refusal(issue(mintCustomerScope({ userId: u.id })));
    expect(err.code).toBe("FORBIDDEN");
    expect(err.message).toBe(LISTING_UPLOAD_ADULT);
    expect(await today(u.id)).toBeNull();
    expect(await rowsOf(u.id)).toHaveLength(0);
  });

  it("[P4-02] an admin-blocked account is refused and nothing is counted", async () => {
    const s = await adultCustomer();
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, s.id));
    const err = await refusal(issue(s.scope));
    expect(err.code).toBe("FORBIDDEN");
    expect(err.message).toBe(LISTING_UPLOAD_ACCOUNT);
    expect(await today(s.id)).toBeNull();
  });

  it("[P4-10] a seller suspended from the Marketplace is refused and nothing is counted (C-218; FOLLOWUPS C7/S3)", async () => {
    const s = await adultCustomer();
    const itemId = newId();
    const actionId = newId();
    await db().insert(moderationItems).values({
      id: itemId,
      kind: "seller",
      targetId: s.id,
      subjectUserId: s.id,
      source: "report",
      status: "decided",
      decidedAt: new Date(),
      slaDueAt: new Date(),
    });
    await db()
      .insert(moderationActions)
      .values({ id: actionId, itemId, action: "suspend", reason: "Repeated scams" });
    await db().insert(marketplaceSuspensions).values({ userId: s.id, actionId, automatic: false });
    const err = await refusal(issue(s.scope));
    expect(err.code).toBe("FORBIDDEN");
    expect(err.message).toBe(LISTING_UPLOAD_SUSPENDED);
    expect(await today(s.id)).toBeNull();
    expect(await rowsOf(s.id)).toHaveLength(0);
  });
});

describe("[P4-10] the quota's Redis call stays out of the database transaction (FOLLOWUPS P4-A close C8)", () => {
  it("[P4-10] the reservation runs before the issue transaction opens, through the service and the route", async () => {
    const s = await adultCustomer();
    quotaCalls.insideTx.length = 0;
    await issue(s.scope);
    expect((await postIssue(s.id, { contentType: "image/jpeg", size: MB })).status).toBe(201);
    expect(quotaCalls.insideTx).toEqual([false, false]);
    expect(isInsideTransaction()).toBe(false);
    expect(await rowsOf(s.id)).toHaveLength(2);
  });

  it("[P4-10] a caller's own transaction can't wrap the issue: it refuses before counting", async () => {
    const s = await adultCustomer();
    await expect(transaction(s.scope, () => issue(s.scope))).rejects.toThrow(
      /outside a transaction/,
    );
    expect(await today(s.id)).toBeNull();
  });
});

describe("[P4-02] shop staff uploads keep the shop's limits", () => {
  it("[P4-02] a staff member's shop uploads don't use their personal quota; the shop's open-upload cap is unchanged", async () => {
    expect(OPEN_UPLOADS_MAX).toBe(20);
    const shop = await makeShop();
    const staff = await makeUser();
    await makeCustomerProfile(staff.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
    await makeStaff(shop.id, staff.id, "staff");
    const scope = mintShopScope({ userId: staff.id, shopId: shop.id, role: "staff" });
    await used(staff.id, UPLOAD_QUOTA.files, UPLOAD_QUOTA.bytes); // personal quota used up
    for (let i = 0; i < 3; i++)
      await transaction(scope, (tx) =>
        issueUpload(
          scope,
          { shopId: shop.id, purpose: "receipt", contentType: "image/jpeg", size: 2 * MB },
          tx,
        ),
      );
    expect(await today(staff.id)).toEqual({ files: UPLOAD_QUOTA.files, bytes: UPLOAD_QUOTA.bytes });
    const shopRows = await db().select().from(uploads).where(eq(uploads.shopId, shop.id));
    expect(shopRows).toHaveLength(3);
  });
});
