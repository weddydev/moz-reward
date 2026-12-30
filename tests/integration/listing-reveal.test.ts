import { Writable } from "node:stream";
import { and, eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as revealRoute } from "@/app/api/market/reveal/route";
import { newId } from "@/lib/id";
import { REVEAL_LIMITS, REVEAL_MESSAGES, REVEAL_TURNSTILE_ACTION } from "@/lib/marketplace/reveal";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type CustomerScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listingReveals, listings, userBlocks, users } from "@/server/db/schema";
import { env } from "@/server/env";
import { type AppError, isAppError } from "@/server/errors";
import { cacheUrl } from "@/server/jobs/connection";
import { createLogger, type Logger } from "@/server/log";
import type * as SentryModule from "@/server/observability/sentry";
import { type Keyring, parseKeyring, sealField } from "@/server/security/field-crypto";
import {
  fieldKeyring,
  listingPhoneContext,
  setFieldKeyringForTests,
} from "@/server/security/field-keys";
import { ipBucket } from "@/server/security/ip-bucket";
import { type Limiter, limiterRedis, UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import { TURNSTILE_BYPASS_TOKEN } from "@/server/security/turnstile";
import { secondsToLondonMidnight } from "@/server/services/listing-limits";
import { loadListingDetail, loadMarketFeed } from "@/server/services/listing-reads";
import { RevealRefused, revealListingNumber } from "@/server/services/listing-reveal";
import { setListingPhoneHidden } from "@/server/services/listings";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { scanKeys } from "../support/redis-keys";

/**
 * [P4-03] step D: reveal a seller's number (plan docs/phases/P4-03-plan.md §3, §9 MUST 1/2, SHOULD 1/4, LOW 2; D1,
 * D6, D7). The service against the real database (`listing_reveal`, owner moz_reveal) and the limiter Redis, and the
 * route `POST /api/market/reveal` for its headers, refusals and leaks. The database's own walls (every outcome, RLS,
 * the 20 count) are tests/integration/reveals-age-db.test.ts.
 */

const sentry = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/server/observability/sentry", async (importOriginal) => {
  const real = await importOriginal<typeof SentryModule>();
  return {
    ...real,
    reportUnexpected: (...args: unknown[]) => {
      sentry.calls.push(args);
    },
  };
});

const DAY = 86_400_000;
const NUMBER = "+447700900123";
/** The number's digits in every way it could be written (E.164, national, spaced). */
const NUMBER_FORMS = /7700\s?900\s?123|447700900123|07700900123/;
const BYPASS = TURNSTILE_BYPASS_TOKEN;

beforeAll(() => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
});
afterAll(() => {
  vi.unstubAllEnvs();
});
afterEach(() => {
  vi.restoreAllMocks();
  setFieldKeyringForTests(undefined);
  sentry.calls.length = 0;
});

/** A fresh client IP per test, so the per-IP buckets of one test never meet another's. */
const freshIp = (): string =>
  `10.${String(Math.floor(Math.random() * 250))}.${String(Math.floor(Math.random() * 250))}.${String(1 + Math.floor(Math.random() * 250))}`;

/** Lets every burst limit through (the race tests are about the day count, not the per-minute burst). */
const noBurst: Limiter = () =>
  Promise.resolve({ ok: true, remaining: 1, resetAt: new Date(Date.now() + 60_000) });

type Buyer = { id: string; scope: CustomerScope };

async function buyer(o: { adult?: boolean } = {}): Promise<Buyer> {
  const adult = o.adult ?? true;
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

async function seller(): Promise<string> {
  return (await buyer()).id;
}

/** A listing written by the owner role, its number sealed for this listing (or, with `sealFor`, another one). */
async function listing(
  sellerId: string,
  o: {
    status?: "active" | "pending_review" | "sold" | "ended" | "removed";
    expiresAt?: Date;
    hidden?: boolean;
    phone?: string | null;
    sealFor?: string;
    ring?: Keyring;
  } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  const phone = o.phone === undefined ? NUMBER : o.phone;
  const sealed = phone
    ? sealField(o.ring ?? fieldKeyring(), phone, listingPhoneContext(o.sealFor ?? id))
    : null;
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: "Road bike",
      description: "Steel frame, 56 cm.",
      pricePence: 12000,
      category: "sports",
      areaLabel: "Camden, NW1",
      sellerType: "private",
      contactPhoneEnc: sealed?.ciphertext ?? null,
      contactPhoneKeyId: sealed?.keyId ?? null,
      contactPhoneHidden: o.hidden ?? false,
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : new Date(),
    });
  return id;
}

async function listingsOf(sellerId: string, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await listing(sellerId));
  return ids;
}

const reveal = (
  b: Buyer,
  listingId: string,
  o: { token?: string; ip?: string; now?: Date; limiter?: Limiter } = {},
) =>
  revealListingNumber(
    b.scope,
    { listingId, ...(o.token === undefined ? {} : { turnstileToken: o.token }) },
    {
      ip: o.ip ?? "local",
      ...(o.now ? { now: o.now } : {}),
      ...(o.limiter ? { limiter: o.limiter } : {}),
    },
  );

async function refusal(run: () => Promise<unknown>): Promise<AppError & { reason?: string }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

const rowsOf = (viewerId: string) =>
  db().select().from(listingReveals).where(eq(listingReveals.viewerId, viewerId));

const londonDayOf = (d: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);

const userSet = (userId: string, now = new Date()) =>
  `${env().REDIS_KEY_PREFIX}reveals-day:${londonDayOf(now)}:${userId}`;
const ipSet = (ip: string, now = new Date()) =>
  `${env().REDIS_KEY_PREFIX}reveals-ip-day:${londonDayOf(now)}:${ipBucket(ip)}`;
const used = (userId: string, now = new Date()) => limiterRedis().scard(userSet(userId, now));

/** Today's London date as the database sees it (the definer's `reveal_day`). */
async function dbToday(): Promise<string> {
  const [r] = (await db().execute(
    sql`SELECT ((now() AT TIME ZONE 'Europe/London')::date)::text AS d`,
  )) as unknown as { d: string }[];
  return r!.d;
}

/** Log rows the database already holds for this buyer (another listing each), as if revealed earlier `day`. */
async function priorReveals(viewerId: string, sellerId: string, n: number, day: string) {
  for (let i = 0; i < n; i++) {
    await db()
      .insert(listingReveals)
      .values({ id: newId(), listingId: newId(), viewerId, sellerId, revealDay: day });
  }
}

/** Every log line written while `run` runs, as JSON text (the real logger's output, children included). */
async function logged(run: () => Promise<unknown>): Promise<string> {
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _enc, done) {
      chunks.push(chunk.toString());
      done();
    },
  });
  const state = (globalThis as { __mozLog?: { logger?: Logger | undefined } }).__mozLog ?? {};
  (globalThis as { __mozLog?: { logger?: Logger | undefined } }).__mozLog = state;
  const before = state.logger;
  state.logger = createLogger({ destination: sink, level: "debug" });
  try {
    await run().catch(() => undefined);
  } finally {
    state.logger = before;
  }
  return chunks.join("");
}

describe("[P4-03] reveal a seller's number", () => {
  it("an 18+ buyer gets the number (E.164 and as written in the UK); the reveal is logged once", async () => {
    const b = await buyer();
    const s = await seller();
    const id = await listing(s);
    expect(await reveal(b, id)).toEqual({ e164: NUMBER, display: "07700 900123" });
    const rows = await rowsOf(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      listingId: id,
      viewerId: b.id,
      sellerId: s,
      revealDay: await dbToday(),
    });
    expect(await used(b.id)).toBe(1);
  });

  it("D1: the same listing again the same UK day is free: no second row, no place, no check", async () => {
    const b = await buyer();
    const s = await seller();
    const ids = await listingsOf(s, 6);
    for (const id of ids.slice(0, 5)) await reveal(b, id);
    // Five used: a new listing would need the check, the same one never does.
    expect(await reveal(b, ids[0]!)).toEqual({ e164: NUMBER, display: "07700 900123" });
    expect(await used(b.id)).toBe(5);
    expect(await rowsOf(b.id)).toHaveLength(5);
  });

  it("a double tap (two at once on one listing) writes one row and takes one place", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const both = await Promise.all([reveal(b, id), reveal(b, id)]);
    expect(both.map((r) => r.e164)).toEqual([NUMBER, NUMBER]);
    expect(await rowsOf(b.id)).toHaveLength(1);
    expect(await used(b.id)).toBe(1);
  });
});

describe("[P4-03] Turnstile from the 6th reveal of the UK day (SECURITY §6)", () => {
  it("5 without a check; the 6th without a token is asked for one and not counted", async () => {
    const b = await buyer();
    const ids = await listingsOf(await seller(), 6);
    for (const id of ids.slice(0, 5)) await reveal(b, id);
    const err = await refusal(() => reveal(b, ids[5]!));
    expect(err).toBeInstanceOf(RevealRefused);
    expect(err).toMatchObject({
      code: "VALIDATION",
      reason: "TURNSTILE_REQUIRED",
      message: REVEAL_MESSAGES.check,
    });
    expect(await used(b.id)).toBe(5);
    expect(await rowsOf(b.id)).toHaveLength(5);
  });

  it("an invalid token is refused and not counted; a valid one reveals", async () => {
    const b = await buyer();
    const ids = await listingsOf(await seller(), 6);
    for (const id of ids.slice(0, 5)) await reveal(b, id);
    const bad = await refusal(() => reveal(b, ids[5]!, { token: "not-a-real-token" }));
    expect(bad).toMatchObject({
      code: "VALIDATION",
      reason: "TURNSTILE_REQUIRED",
      message: REVEAL_MESSAGES.checkFailed,
    });
    expect(await used(b.id)).toBe(5);
    expect(await reveal(b, ids[5]!, { token: BYPASS })).toMatchObject({ e164: NUMBER });
    expect(await used(b.id)).toBe(6);
    expect(await rowsOf(b.id)).toHaveLength(6);
  });

  it("the token is checked for the reveal action; Cloudflare down → try again in a minute, nothing counted", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const seen: unknown[] = [];
    const down = (token: string | null | undefined, ip: string, expect?: unknown) => {
      seen.push({ token, ip, expect });
      return Promise.resolve({ ok: false as const, reason: "unavailable" });
    };
    const err = await refusal(() =>
      revealListingNumber(
        b.scope,
        { listingId: id, turnstileToken: "tok" },
        { ip: "203.0.113.9", verify: down },
      ),
    );
    expect(seen).toEqual([
      { token: "tok", ip: "203.0.113.9", expect: { action: REVEAL_TURNSTILE_ACTION } },
    ]);
    expect(err).toMatchObject({
      code: "UNAVAILABLE",
      message: REVEAL_MESSAGES.checkDown,
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
    expect(await used(b.id)).toBe(0);
    expect(await rowsOf(b.id)).toHaveLength(0);
  });
});

describe("[P4-03] 20 a UK day, counted per buyer across every listing", () => {
  it("the 21st is refused (RATE_LIMITED, friendly words, Retry-After to London midnight), nothing written", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const now = new Date();
    await limiterRedis().sadd(userSet(b.id, now), ...Array.from({ length: 20 }, () => newId()));
    const err = await refusal(() => reveal(b, id, { token: BYPASS, now }));
    expect(err).toMatchObject({
      code: "RATE_LIMITED",
      reason: "DAILY_LIMIT",
      message: "You can reveal 20 numbers a day. Please try again tomorrow.",
      retryAfterSec: secondsToLondonMidnight(now),
    });
    expect(await rowsOf(b.id)).toHaveLength(0);
    expect(await used(b.id, now)).toBe(20);
  });

  it("25 at once from zero → exactly 20 numbers; 20 rows and 20 places, the 5 others refused", async () => {
    const b = await buyer();
    const ids = await listingsOf(await seller(), 25);
    const results = await Promise.allSettled(
      ids.map((id) => reveal(b, id, { token: BYPASS, limiter: noBurst })),
    );
    const numbers = results.filter((r) => r.status === "fulfilled");
    expect(numbers).toHaveLength(REVEAL_LIMITS.perDay);
    const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason as AppError] : []));
    expect(refused.map((e) => e.code)).toEqual(Array(5).fill("RATE_LIMITED"));
    expect(await rowsOf(b.id)).toHaveLength(20);
    expect(await used(b.id)).toBe(20);
  });

  it("25 at once with room for 3 → exactly 3 numbers (the real burst limit on), counts consistent", async () => {
    const b = await buyer();
    const s = await seller();
    const ids = await listingsOf(s, 25);
    const today = await dbToday();
    const earlier = Array.from({ length: 17 }, () => newId());
    await limiterRedis().sadd(userSet(b.id), ...earlier);
    for (const listingId of earlier) {
      await db()
        .insert(listingReveals)
        .values({ id: newId(), listingId, viewerId: b.id, sellerId: s, revealDay: today });
    }
    const results = await Promise.allSettled(ids.map((id) => reveal(b, id, { token: BYPASS })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await rowsOf(b.id)).toHaveLength(20);
    expect(await used(b.id)).toBe(20);
  });

  it("the database counts again: after a Redis flush the 21st is still refused and its place given back", async () => {
    const b = await buyer();
    const s = await seller();
    const id = await listing(s);
    await priorReveals(b.id, s, 20, await dbToday());
    const err = await refusal(() => reveal(b, id));
    expect(err).toMatchObject({ code: "RATE_LIMITED", reason: "DAILY_LIMIT" });
    expect(await used(b.id)).toBe(0);
    expect(await rowsOf(b.id)).toHaveLength(20);
  });

  it("[P5-14] after a Redis flush the day's repeats are still free: all 20 different numbers, the 21st refused", async () => {
    const b = await buyer();
    const ids = await listingsOf(await seller(), 21);
    const open = (id: string) => reveal(b, id, { token: BYPASS, limiter: noBurst });
    for (const id of ids.slice(0, 10)) await open(id);
    await limiterRedis().del(userSet(b.id), ipSet("local"));
    // The same ten again, then ten new ones: a repeat's place in Redis never takes one of the database's 20.
    for (const id of ids.slice(0, 20)) expect((await open(id)).e164).toBe(NUMBER);
    expect(await rowsOf(b.id)).toHaveLength(20);
    expect(await refusal(() => open(ids[20]!))).toMatchObject({ reason: "DAILY_LIMIT" });
  });

  it("yesterday's reveals don't count today (the database's London day)", async () => {
    const b = await buyer();
    const s = await seller();
    const yesterday = londonDayOf(new Date(Date.now() - DAY));
    await priorReveals(b.id, s, 20, yesterday === (await dbToday()) ? "2000-01-01" : yesterday);
    expect(await reveal(b, await listing(s))).toMatchObject({ e164: NUMBER });
  });

  it("the Redis day turns at London midnight: 23:59:59 is the old day, 00:00:00 the new one (GMT and BST)", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    for (const [last, first] of [
      ["2026-12-10T23:59:59Z", "2026-12-11T00:00:00Z"],
      ["2026-07-01T22:59:59Z", "2026-07-01T23:00:00Z"],
    ] as const) {
      const before = new Date(last);
      await limiterRedis().sadd(
        userSet(b.id, before),
        ...Array.from({ length: 20 }, () => newId()),
      );
      expect(await refusal(() => reveal(b, id, { now: before }))).toMatchObject({
        code: "RATE_LIMITED",
      });
      expect((await refusal(() => reveal(b, id, { now: before }))).retryAfterSec).toBe(1);
      // A second later is a new London day: a place again (the database then reveals with its own clock).
      expect(await reveal(b, id, { now: new Date(first) })).toMatchObject({ e164: NUMBER });
      expect(await used(b.id, new Date(first))).toBe(1);
    }
  });

  it("on both DST days the limit lasts until that day's London midnight (23 h and 25 h days)", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    for (const [at, wait] of [
      ["2026-03-29T12:00:00Z", 11 * 3600], // BST from 01:00 UTC: midnight is 23:00 UTC
      ["2026-10-25T12:00:00Z", 12 * 3600], // GMT from 01:00 UTC: midnight is 00:00 UTC
    ] as const) {
      const now = new Date(at);
      await limiterRedis().sadd(userSet(b.id, now), ...Array.from({ length: 20 }, () => newId()));
      expect(await refusal(() => reveal(b, id, { now }))).toMatchObject({
        code: "RATE_LIMITED",
        retryAfterSec: wait,
      });
    }
  });
});

describe("[P4-03] per-IP limits (§9 SHOULD 1, plan D7)", () => {
  it("60 distinct listings a UK day from one IP; a listing already revealed from it still opens", async () => {
    const b = await buyer();
    const s = await seller();
    const [fresh, seen] = [await listing(s), await listing(s)];
    const ip = freshIp();
    await limiterRedis().sadd(ipSet(ip), seen, ...Array.from({ length: 59 }, () => newId()));
    const err = await refusal(() => reveal(b, fresh, { ip }));
    expect(err).toMatchObject({
      code: "RATE_LIMITED",
      reason: "DAILY_LIMIT",
      message: REVEAL_MESSAGES.ipDaily,
    });
    expect(await used(b.id)).toBe(0);
    expect(await reveal(b, seen, { ip })).toMatchObject({ e164: NUMBER });
    expect(await limiterRedis().scard(ipSet(ip))).toBe(60);
  });

  it("an unknown client IP is one strict bucket: 15 a day", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const key = ipSet("unknown");
    await limiterRedis().del(key);
    await limiterRedis().sadd(key, ...Array.from({ length: 15 }, () => newId()));
    const err = await refusal(() => reveal(b, id, { ip: "unknown" }));
    expect(err).toMatchObject({ code: "RATE_LIMITED", message: REVEAL_MESSAGES.ipDaily });
    await limiterRedis().del(key);
  });

  it("a refused reveal gives the IP place back only if it took it", async () => {
    const s = await seller();
    const id = await listing(s, { hidden: true });
    const ip = freshIp();
    const [a, b] = [await buyer(), await buyer()];
    expect(await refusal(() => reveal(a, id, { ip }))).toMatchObject({ reason: "HIDDEN" });
    expect(await limiterRedis().scard(ipSet(ip))).toBe(0);
    // Another buyer on the same IP had this listing in the IP set already: b's refusal leaves it there.
    await limiterRedis().sadd(ipSet(ip), id);
    expect(await refusal(() => reveal(b, id, { ip }))).toMatchObject({ reason: "HIDDEN" });
    expect(await limiterRedis().sismember(ipSet(ip), id)).toBe(1);
  });

  it("burst: 10 a minute per buyer, failing closed", async () => {
    const b = await buyer();
    const ids = await listingsOf(await seller(), 11);
    for (const id of ids.slice(0, 10)) await reveal(b, id, { token: BYPASS });
    expect(await refusal(() => reveal(b, ids[10]!, { token: BYPASS }))).toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(await used(b.id)).toBe(10);
    const down: Limiter = () =>
      Promise.resolve({ ok: false, remaining: 0, resetAt: new Date(), degraded: true });
    const c = await buyer();
    expect(await refusal(() => reveal(c, ids[0]!, { limiter: down }))).toMatchObject({
      code: "UNAVAILABLE",
      status: 503,
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
  });
});

describe("[P4-03] Redis unreachable → refused, 503 + Retry-After (SECURITY §1 risk 4)", () => {
  it("the day counter down refuses the reveal and writes nothing", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    vi.spyOn(limiterRedis(), "eval").mockRejectedValue(new Error("connection refused"));
    const err = await refusal(() => reveal(b, id));
    expect(err).toMatchObject({
      code: "UNAVAILABLE",
      status: 503,
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
    expect(await rowsOf(b.id)).toHaveLength(0);
  });

  it("a failed refund is logged and ignored (the database still counts)", async () => {
    const b = await buyer();
    const id = await listing(await seller(), { hidden: true });
    const redis = limiterRedis();
    const real = redis.eval.bind(redis);
    let calls = 0;
    vi.spyOn(redis, "eval").mockImplementation((...args: Parameters<typeof redis.eval>) => {
      calls++;
      return calls === 1 ? real(...args) : Promise.reject(new Error("gone"));
    });
    expect(await refusal(() => reveal(b, id))).toMatchObject({ reason: "HIDDEN" });
    vi.restoreAllMocks();
    expect(await used(b.id)).toBe(1);
  });
});

describe("[P4-03] refusals: nothing counted, nothing logged", () => {
  async function expectRefused(b: Buyer, id: string, shape: Record<string, unknown>) {
    expect(await refusal(() => reveal(b, id))).toMatchObject(shape);
    expect(await used(b.id)).toBe(0);
    expect(await rowsOf(b.id)).toHaveLength(0);
  }

  it("no 18+ confirmation → FORBIDDEN ADULT_REQUIRED (the age sheet opens)", async () => {
    const b = await buyer({ adult: false });
    await expectRefused(b, await listing(await seller()), {
      code: "FORBIDDEN",
      reason: "ADULT_REQUIRED",
      message: REVEAL_MESSAGES.adult,
    });
  });

  it("an admin-blocked buyer → FORBIDDEN", async () => {
    const b = await buyer();
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, b.id));
    await expectRefused(b, await listing(await seller()), { code: "FORBIDDEN" });
  });

  it('hidden (or no number) → "The seller has hidden their number"', async () => {
    const s = await seller();
    await expectRefused(await buyer(), await listing(s, { hidden: true }), {
      code: "CONFLICT",
      reason: "HIDDEN",
      message: "The seller has hidden their number.",
    });
    await expectRefused(await buyer(), await listing(s, { phone: null }), { reason: "HIDDEN" });
  });

  it("the seller hides between page load and tap: the next reveal is refused at once; showing it again reopens it", async () => {
    const s = await seller();
    const id = await listing(s);
    expect(await reveal(await buyer(), id)).toMatchObject({ e164: NUMBER });
    // Step E: through the seller's own action path (moz_app, RLS, the guard's hide rule), not the owner role.
    const sellerScope = mintCustomerScope({ userId: s });
    await setListingPhoneHidden(sellerScope, { listingId: id, hidden: true });
    await expectRefused(await buyer(), id, { reason: "HIDDEN" });
    await setListingPhoneHidden(sellerScope, { listingId: id, hidden: false });
    expect(await reveal(await buyer(), id)).toMatchObject({ e164: NUMBER });
  });

  it("not live: sold, ended or expired → ENDED; waiting for review, removed or unknown → NOT_FOUND", async () => {
    const s = await seller();
    for (const status of ["sold", "ended"] as const) {
      await expectRefused(await buyer(), await listing(s, { status }), {
        code: "CONFLICT",
        reason: "ENDED",
        message: "This listing has ended.",
      });
    }
    await expectRefused(
      await buyer(),
      await listing(s, { expiresAt: new Date(Date.now() - 1000) }),
      {
        reason: "ENDED",
      },
    );
    for (const status of ["pending_review", "removed"] as const) {
      await expectRefused(await buyer(), await listing(s, { status }), {
        code: "NOT_FOUND",
        message: REVEAL_MESSAGES.gone,
      });
    }
    await expectRefused(await buyer(), newId(), { code: "NOT_FOUND" });
  });

  it("the seller admin-blocked or erased mid-view → NOT_FOUND", async () => {
    for (const set of [{ blockedAt: new Date() }, { erasedAt: new Date() }]) {
      const s = await seller();
      const id = await listing(s);
      await db().update(users).set(set).where(eq(users.id, s));
      await expectRefused(await buyer(), id, { code: "NOT_FOUND" });
    }
  });

  it("blocked pair, either way → NOT_FOUND", async () => {
    for (const buyerBlocks of [true, false]) {
      const b = await buyer();
      const s = await seller();
      const id = await listing(s);
      await db()
        .insert(userBlocks)
        .values(
          buyerBlocks ? { blockerId: b.id, blockedId: s } : { blockerId: s, blockedId: b.id },
        );
      await expectRefused(b, id, { code: "NOT_FOUND" });
    }
  });

  it('the seller on their own listing → CONFLICT "This is your listing" (D3)', async () => {
    const s = await buyer();
    await expectRefused(s, await listing(s.id), {
      code: "CONFLICT",
      reason: "OWN",
      message: REVEAL_MESSAGES.own,
    });
  });
});

describe("[P4-03] §9 MUST 1: a number that can't be opened is not a reveal", () => {
  it("a wrong AAD (sealed for another listing) → 500; the log row rolled back and the place given back", async () => {
    const b = await buyer();
    const id = await listing(await seller(), { sealFor: newId() });
    const lines = await logged(async () => {
      expect(await refusal(() => reveal(b, id))).toMatchObject({ code: "INTERNAL", status: 500 });
    });
    expect(await rowsOf(b.id)).toHaveLength(0);
    expect(await used(b.id)).toBe(0);
    const [row] = await db()
      .select({ enc: listings.contactPhoneEnc, keyId: listings.contactPhoneKeyId })
      .from(listings)
      .where(eq(listings.id, id));
    expect(lines).toContain("could not be opened");
    expect(lines).toContain('"kind":"integrity"');
    expect(lines).not.toContain(row!.enc!);
    expect(lines).not.toContain(row!.keyId!);
    expect(JSON.stringify(sentry.calls)).not.toContain(row!.keyId!);
    expect(sentry.calls).toHaveLength(1);
  });

  it("the key that sealed it is missing → 500, nothing kept", async () => {
    const b = await buyer();
    const other = parseKeyring({ key: Buffer.alloc(32, 7).toString("base64") });
    const id = await listing(await seller(), { ring: other });
    expect(await refusal(() => reveal(b, id))).toMatchObject({ code: "INTERNAL" });
    expect(await rowsOf(b.id)).toHaveLength(0);
    expect(await used(b.id)).toBe(0);
  });

  it("the AAD is the request's own listing id: a ciphertext copied from another listing doesn't open", async () => {
    const b = await buyer();
    const s = await seller();
    const source = await listing(s, { phone: "+447700900999" });
    const target = await listing(s);
    const [src] = await db()
      .select({ enc: listings.contactPhoneEnc, keyId: listings.contactPhoneKeyId })
      .from(listings)
      .where(eq(listings.id, source));
    await db()
      .update(listings)
      .set({ contactPhoneEnc: src!.enc, contactPhoneKeyId: src!.keyId })
      .where(eq(listings.id, target));
    expect(await refusal(() => reveal(b, target))).toMatchObject({ code: "INTERNAL" });
    expect(await rowsOf(b.id)).toHaveLength(0);
  });
});

describe("[P4-03] POST /api/market/reveal (plan D6, §9 SHOULD 4, LOW 2)", () => {
  const origin = (): string => new URL(env().APP_URL).origin;
  const post = (
    body: unknown,
    o: { headers?: Record<string, string>; raw?: string } = {},
  ): Request =>
    new Request(`${origin()}/api/market/reveal`, {
      method: "POST",
      headers: { origin: origin(), "content-type": "application/json", ...o.headers },
      body: o.raw ?? JSON.stringify(body),
    });
  const asBuyer = async (b: Buyer, req: Request): Promise<Response> =>
    runAsPrincipal(
      await loadPrincipal({ userId: b.id, mfaVerified: false, sessionCreatedAt: new Date() }),
      () => revealRoute(req),
    );
  const expectPrivate = (res: Response) => {
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")).toBe("Cookie");
  };

  it("answers the number with private, no-store and Vary: Cookie", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const res = await asBuyer(b, post({ listingId: id }));
    expect(res.status).toBe(200);
    expectPrivate(res);
    expect(await res.json()).toEqual({ data: { e164: NUMBER, display: "07700 900123" } });
  });

  it("refusals carry the same headers, the reason and Retry-After where it applies", async () => {
    const b = await buyer();
    const id = await listing(await seller(), { hidden: true });
    const hidden = await asBuyer(b, post({ listingId: id }));
    expect(hidden.status).toBe(409);
    expectPrivate(hidden);
    expect(await hidden.json()).toEqual({
      ok: false,
      error: { code: "CONFLICT", message: REVEAL_MESSAGES.hidden, reason: "HIDDEN" },
    });
    const live = await listing(await seller());
    await limiterRedis().sadd(userSet(b.id), ...Array.from({ length: 20 }, () => newId()));
    const limited = await asBuyer(b, post({ listingId: live, turnstileToken: BYPASS }));
    expect(limited.status).toBe(429);
    expectPrivate(limited);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await limited.json()) as { error: { reason: string } }).error.reason).toBe(
      "DAILY_LIMIT",
    );
  });

  it("[P4-10] a statement timeout on the definer call → 503 + Retry-After; nothing logged, the place given back", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    // Another session holds listing_reveals so the definer's insert waits past the pool's statement_timeout
    // (5 s in test, `src/server/db/client.ts`): Postgres cancels it with 57014 (FOLLOWUPS P4-03 handoff).
    const res = await db().transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE listing_reveals IN EXCLUSIVE MODE`);
      return asBuyer(b, post({ listingId: id }));
    });
    expect(res.status).toBe(503);
    expectPrivate(res);
    expect(res.headers.get("retry-after")).toBe(String(UNAVAILABLE_RETRY_SEC));
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("UNAVAILABLE");
    expect(await used(b.id)).toBe(0);
    expect(await rowsOf(b.id)).toHaveLength(0);
  }, 30_000);

  it("a visitor: 401 with a sign-in link back to the listing, built from the validated id only", async () => {
    const id = await listing(await seller());
    const res = await runAsPrincipal(null, () =>
      revealRoute(post({ listingId: id.toUpperCase() })),
    );
    expect(res.status).toBe(401);
    expectPrivate(res);
    const body = (await res.json()) as { signIn: string; error: { code: string } };
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(body.signIn).toBe(`/sign-in?returnTo=${encodeURIComponent(`/market/${id}`)}`);
    const bad = await runAsPrincipal(null, () => revealRoute(post({ listingId: "../admin" })));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as Record<string, unknown>).signIn).toBeUndefined();
  });

  it("refused before anything else: a cross-site POST (403), not JSON (400), too big (413), extra fields (400)", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const cross = await asBuyer(
      b,
      post({ listingId: id }, { headers: { origin: "https://evil.example" } }),
    );
    expect(cross.status).toBe(403);
    expectPrivate(cross);
    const form = await asBuyer(
      b,
      post(null, {
        headers: { "content-type": "application/x-www-form-urlencoded" },
        raw: `listingId=${id}`,
      }),
    );
    expect(form.status).toBe(400);
    const plain = await asBuyer(
      b,
      post(null, {
        headers: { "content-type": "text/plain" },
        raw: JSON.stringify({ listingId: id }),
      }),
    );
    expect(plain.status).toBe(400);
    const big = await asBuyer(b, post({ listingId: id, turnstileToken: "x".repeat(5000) }));
    expect(big.status).toBe(413);
    const extra = await asBuyer(b, post({ listingId: id, viewerId: newId() }));
    expect(extra.status).toBe(400);
    expect(await used(b.id)).toBe(0);
    expect(await rowsOf(b.id)).toHaveLength(0);
  });

  it("the marketplace flag off → 404, even for a visitor", async () => {
    vi.stubEnv("FLAG_MARKETPLACE", "false");
    try {
      const id = newId();
      const res = await runAsPrincipal(null, () => revealRoute(post({ listingId: id })));
      expect(res.status).toBe(404);
      expectPrivate(res);
    } finally {
      vi.stubEnv("FLAG_MARKETPLACE", "true");
    }
  });

  it("a 500 body never carries the ciphertext, the key id or the number", async () => {
    const b = await buyer();
    const id = await listing(await seller(), { sealFor: newId() });
    const res = await asBuyer(b, post({ listingId: id }));
    expect(res.status).toBe(500);
    expectPrivate(res);
    const text = await res.text();
    const [row] = await db()
      .select({ enc: listings.contactPhoneEnc, keyId: listings.contactPhoneKeyId })
      .from(listings)
      .where(eq(listings.id, id));
    expect(text).not.toContain(row!.enc!);
    expect(text).not.toContain(row!.keyId!);
    expect(text).not.toMatch(NUMBER_FORMS);
    expect(JSON.parse(text)).toEqual({
      ok: false,
      error: { code: "INTERNAL", message: "Something went wrong. Please try again." },
    });
  });

  it("the number reaches no log line, Sentry report, Redis key or value, and no listing read, before or after", async () => {
    const b = await buyer();
    const id = await listing(await seller());
    const reads = async () =>
      JSON.stringify([
        await loadMarketFeed(b.scope, { search: null, category: null, cursor: null }),
        await loadMarketFeed(null, { search: null, category: null, cursor: null }),
        await loadListingDetail(b.scope, id),
        await loadListingDetail(null, id),
      ]);
    expect(await reads()).not.toMatch(NUMBER_FORMS);
    const lines = await logged(async () => {
      const res = await asBuyer(b, post({ listingId: id, turnstileToken: BYPASS }));
      expect(res.status).toBe(200);
      await res.body?.cancel();
    });
    expect(lines).not.toMatch(NUMBER_FORMS);
    expect(lines).not.toContain(BYPASS);
    expect(JSON.stringify(sentry.calls)).not.toMatch(NUMBER_FORMS);
    expect(await reads()).not.toMatch(NUMBER_FORMS);
    // Both Redis instances: the day sets hold listing ids only; the feed cache holds public card data only.
    // Read on plain connections, not the app's clients: those carry tight deadlines by design (cache 250 ms,
    // limiter 750 ms), and a whole-keyspace scan plus a read per key outlasts them under a gate's load
    // (KI-248). The app's own reads and writes above still go through the real clients.
    const urls = [env().REDIS_URL, cacheUrl()];
    const scanners = urls.map((url) => new Redis(url));
    try {
      for (const [i, redis] of scanners.entries()) {
        const keys = await scanKeys(urls[i] ?? "", `${env().REDIS_KEY_PREFIX}*`);
        expect(keys.join("\n")).not.toMatch(NUMBER_FORMS);
        const values = await Promise.all(
          keys.map(async (k) => {
            const type = await redis.type(k);
            if (type === "string") return (await redis.get(k)) ?? "";
            if (type === "set") return (await redis.smembers(k)).join(",");
            if (type === "zset") return (await redis.zrange(k, "0", "-1")).join(",");
            if (type === "hash") return JSON.stringify(await redis.hgetall(k));
            return "";
          }),
        );
        expect(values.join("\n")).not.toMatch(NUMBER_FORMS);
      }
    } finally {
      for (const redis of scanners) redis.disconnect();
    }
    expect(await limiterRedis().smembers(userSet(b.id))).toEqual([id]);
    const [row] = await db()
      .select()
      .from(listingReveals)
      .where(and(eq(listingReveals.viewerId, b.id), eq(listingReveals.listingId, id)));
    expect(JSON.stringify(row)).not.toMatch(NUMBER_FORMS);
  });
});
