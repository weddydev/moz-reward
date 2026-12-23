import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANALYTICS_CSV_COLUMNS,
  ANALYTICS_RANGES,
  analyticsWindow,
} from "@/lib/dashboard/analytics";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { ledgerEntries } from "@/server/db/schema/ledger";
import { isAppError } from "@/server/errors";
import { withScope } from "@/server/repos/_base";
import type * as AnalyticsRepo from "@/server/repos/analytics";
import { ISSUED_TYPES } from "@/server/repos/dashboard";
import { ipLimit, limit, userKey } from "@/server/security/rate-limit";
import type * as RequestModule from "@/server/security/request";
import {
  ANALYTICS_CSV_LIMITS,
  downloadAnalyticsCsv,
  loadAnalytics,
  loadTopCustomers,
} from "@/server/services/analytics";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { todayAgo } from "../support/uk-clock";

// A request that names a client address is read as behind Caddy, so the CSV route's per-IP limit is live; one
// without (every other test) stays "local", as before.
vi.mock("@/server/security/request", async (importOriginal) => {
  const actual = await importOriginal<typeof RequestModule>();
  return {
    ...actual,
    clientIp: (headers: Headers) =>
      headers.has("x-forwarded-for") ? actual.clientIp(headers, "caddy") : actual.clientIp(headers),
  };
});
// A fault the CSV route's read can be made to throw (its rethrow of anything that isn't an AppError).
const fault = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock("@/server/repos/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof AnalyticsRepo>();
  return {
    ...actual,
    readAnalytics: (...args: Parameters<typeof actual.readAnalytics>) => {
      if (fault.error) return Promise.reject(fault.error);
      return actual.readAnalytics(...args);
    },
  };
});
afterEach(() => {
  fault.error = undefined;
});

// Outside a request: no headers (the route's principal comes from runAsPrincipal) and an empty cookie store.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P2-07 Analytics against the real database and roles: the page's numbers reconcile with raw ledger and
 * membership sums for 7, 30 and 90 days; UK days across a clock change; reversals; repeat visitors; member
 * growth; the owner-only top customers; the aggregates-only CSV route. Authz for every role:
 * tests/authz/analytics.authz.test.ts.
 */

type LedgerType = (typeof ledgerEntries.$inferInsert)["type"];
type Row = { type: LedgerType; points: number; at: Date; membershipId: string };

async function ledgerAt(shopId: string, rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  await db()
    .insert(ledgerEntries)
    .values(
      rows.map((r) => ({
        membershipId: r.membershipId,
        shopId,
        type: r.type,
        points: r.points,
        idempotencyKey: `${newId()}:${r.type}`,
        createdAt: r.at,
      })),
    );
}

async function shopWithOwner() {
  const [owner, shop] = await Promise.all([makeUser(), makeShop({ status: "active" })]);
  await makeStaff(shop.id, owner.id, "owner");
  return {
    owner,
    shop,
    scope: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }),
  };
}

async function member(shopId: string, joinedAt: Date, over: { leftAt?: Date; name?: string } = {}) {
  const user = await makeUser();
  await makeCustomerProfile(user.id, { fullName: over.name ?? "Test Member" });
  return makeMembership(user.id, shopId, {
    joinedAt,
    ...(over.leftAt ? { leftAt: over.leftAt } : {}),
  });
}

/** A small deterministic generator, so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const NOW = new Date("2026-11-30T15:00:00Z");
const DAY = 86_400_000;

describe("[P2-07] analytics reconcile with the ledger", () => {
  it("[P2-07] totals and daily rows equal raw ledger and membership sums for 7, 30 and 90 days", async () => {
    const a = await shopWithOwner();
    const b = await shopWithOwner();
    const rand = rng(7);
    const membersA = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        member(
          a.shop.id,
          new Date(NOW.getTime() - (120 - i * 9) * DAY),
          i % 5 === 4 ? { leftAt: new Date(NOW.getTime() - (40 - i) * DAY) } : {},
        ),
      ),
    );
    const otherB = await member(b.shop.id, new Date(NOW.getTime() - 100 * DAY));
    const rows: Row[] = [];
    const types: [LedgerType, number][] = [
      ["earn", 100],
      ["earn", 40],
      ["bonus_streak", 25],
      ["bonus_referral", 50],
      ["bonus_game", 10],
      ["reversal", -100],
      ["redeem", 0],
      ["expiry", -30],
      ["adjustment", 15],
    ];
    for (let i = 0; i < 400; i += 1) {
      const m = membersA[Math.floor(rand() * membersA.length)]!;
      const [type, points] = types[Math.floor(rand() * types.length)]!;
      // 0–110 days back, to the second: rows before, inside and on both edges of every range.
      rows.push({
        type,
        points,
        membershipId: m.id,
        at: new Date(NOW.getTime() - Math.floor(rand() * 110 * DAY)),
      });
    }
    // The range edges exactly: the first instant in, the first instant after (tomorrow 00:00 UK).
    const { from: from7, to: to7 } = analyticsWindow(NOW, 7);
    rows.push({ type: "earn", points: 5, membershipId: membersA[0]!.id, at: from7 });
    rows.push({
      type: "earn",
      points: 5,
      membershipId: membersA[0]!.id,
      at: new Date(from7.getTime() - 1),
    });
    rows.push({ type: "earn", points: 5, membershipId: membersA[0]!.id, at: to7 });
    await ledgerAt(a.shop.id, rows);
    await ledgerAt(b.shop.id, [
      { type: "earn", points: 999, membershipId: otherB.id, at: new Date(NOW.getTime() - DAY) },
    ]);

    for (const range of ANALYTICS_RANGES) {
      const { from, to, days } = analyticsWindow(NOW, range);
      const report = await loadAnalytics(a.scope, range, NOW);
      const inRange = rows.filter((r) => r.at >= from && r.at < to);
      const earn = inRange.filter((r) => r.type === "earn");
      const issued = inRange.filter((r) => (ISSUED_TYPES as readonly string[]).includes(r.type));

      expect(report.days.map((d) => d.date)).toEqual(days.map((d) => d.date));
      expect(report.summary.visits, `visits ${String(range)}`).toBe(earn.length);
      expect(report.summary.gold, `gold ${String(range)}`).toBe(
        issued.reduce((s, r) => s + r.points, 0),
      );
      expect(report.summary.redeemed).toBe(inRange.filter((r) => r.type === "redeem").length);
      expect(report.summary.claims).toBe(0);
      // Each UK day's visits equal that day's raw count.
      for (const [i, d] of days.entries()) {
        const raw = earn.filter((r) => r.at >= d.start && r.at < d.end).length;
        expect(report.days[i]!.visits, `${d.date} visits`).toBe(raw);
      }
      // Repeat: distinct visitors in range; returning = an earlier earn, or two in range.
      const visitors = new Set(earn.map((r) => r.membershipId));
      const returning = [...visitors].filter(
        (id) =>
          earn.filter((r) => r.membershipId === id).length > 1 ||
          rows.some((r) => r.type === "earn" && r.membershipId === id && r.at < from),
      );
      expect(report.summary.visitors).toBe(visitors.size);
      expect(report.summary.returning).toBe(returning.length);
      // Members: joined before the end and not left by then.
      const membersEnd = membersA.filter(
        (m) => m.joinedAt < to && (m.leftAt === null || m.leftAt >= to),
      ).length;
      const membersStart = membersA.filter(
        (m) => m.joinedAt < from && (m.leftAt === null || m.leftAt >= from),
      ).length;
      expect(report.summary.membersStart, `members at start ${String(range)}`).toBe(membersStart);
      expect(report.summary.membersEnd, `members at end ${String(range)}`).toBe(membersEnd);
      expect(report.summary.joins).toBe(
        membersA.filter((m) => m.joinedAt >= from && m.joinedAt < to).length,
      );
    }
  });

  it("[P2-07] a range across the autumn clock change counts each UK day once (25-hour Sunday)", async () => {
    const a = await shopWithOwner();
    const m = await member(a.shop.id, new Date("2026-10-01T10:00:00Z"));
    await ledgerAt(a.shop.id, [
      { type: "earn", points: 10, membershipId: m.id, at: new Date("2026-10-24T22:59:59Z") }, // Sat 23:59:59 BST
      { type: "earn", points: 10, membershipId: m.id, at: new Date("2026-10-24T23:00:00Z") }, // Sun 00:00 BST
      { type: "earn", points: 10, membershipId: m.id, at: new Date("2026-10-25T23:59:59Z") }, // Sun 23:59:59 GMT
      { type: "earn", points: 10, membershipId: m.id, at: new Date("2026-10-26T00:00:00Z") }, // Mon 00:00 GMT
    ]);
    const report = await loadAnalytics(a.scope, 7, new Date("2026-10-27T12:00:00Z"));
    expect(report.days.map((d) => d.date)).toEqual([
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-24",
      "2026-10-25",
      "2026-10-26",
      "2026-10-27",
    ]);
    expect(report.days.map((d) => d.visits)).toEqual([0, 0, 0, 1, 2, 1, 0]);
    expect(report.summary.visits).toBe(4);
  });

  it("[P2-07] a reversal after an award counts as issued − reversed, on the day it was reversed", async () => {
    const a = await shopWithOwner();
    const m = await member(a.shop.id, new Date("2026-11-01T10:00:00Z"));
    await ledgerAt(a.shop.id, [
      { type: "earn", points: 120, membershipId: m.id, at: new Date("2026-11-27T10:00:00Z") },
      { type: "reversal", points: -120, membershipId: m.id, at: new Date("2026-11-28T09:00:00Z") },
    ]);
    const report = await loadAnalytics(a.scope, 7, NOW);
    const byDate = new Map(report.days.map((d) => [d.date, d]));
    expect(byDate.get("2026-11-27")).toMatchObject({ visits: 1, gold: 120 });
    expect(byDate.get("2026-11-28")).toMatchObject({ visits: 0, gold: -120 });
    expect(report.summary).toMatchObject({ visits: 1, gold: 0 });
  });

  it("[P2-07] repeat visitors: before the range, two days in it, twice in one day, and once only", async () => {
    const a = await shopWithOwner();
    const joined = new Date("2026-10-01T10:00:00Z");
    const [before, twoDays, sameDay, once] = await Promise.all([
      member(a.shop.id, joined),
      member(a.shop.id, joined),
      member(a.shop.id, joined),
      member(a.shop.id, joined),
    ]);
    const at = (iso: string) => new Date(iso);
    await ledgerAt(a.shop.id, [
      { type: "earn", points: 10, membershipId: before.id, at: at("2026-11-01T10:00:00Z") },
      { type: "earn", points: 10, membershipId: before.id, at: at("2026-11-26T10:00:00Z") },
      { type: "earn", points: 10, membershipId: twoDays.id, at: at("2026-11-26T11:00:00Z") },
      { type: "earn", points: 10, membershipId: twoDays.id, at: at("2026-11-28T11:00:00Z") },
      { type: "earn", points: 10, membershipId: sameDay.id, at: at("2026-11-28T09:00:00Z") },
      { type: "earn", points: 10, membershipId: sameDay.id, at: at("2026-11-28T17:00:00Z") },
      { type: "earn", points: 10, membershipId: once.id, at: at("2026-11-28T12:00:00Z") },
    ]);
    const report = await loadAnalytics(a.scope, 7, NOW);
    const byDate = new Map(report.days.map((d) => [d.date, d]));
    // 26 Nov: `before` came back (an earlier visit), `twoDays` is new that day.
    expect(byDate.get("2026-11-26")).toMatchObject({
      visitors: 2,
      returning: 1,
      repeatPercent: 50,
    });
    // 28 Nov: `twoDays` (second day), `sameDay` (twice that day) came back; `once` is new.
    expect(byDate.get("2026-11-28")).toMatchObject({
      visitors: 3,
      returning: 2,
      repeatPercent: 67,
    });
    expect(byDate.get("2026-11-29")).toMatchObject({ visitors: 0, returning: 0, repeatPercent: 0 });
    // The period counts each member once: 3 of 4 have visited more than once.
    expect(report.summary).toMatchObject({
      visitors: 4,
      returning: 3,
      repeatPercent: 75,
      visits: 6,
    });
  });

  it("[P2-07] member growth: members at the start, joins and leaves per day, total at each day's end", async () => {
    const a = await shopWithOwner();
    await Promise.all([
      member(a.shop.id, new Date("2026-10-01T10:00:00Z")), // before the range, still a member
      member(a.shop.id, new Date("2026-10-01T10:00:00Z"), {
        leftAt: new Date("2026-11-01T10:00:00Z"),
      }), // left before
      member(a.shop.id, new Date("2026-10-01T10:00:00Z"), {
        leftAt: new Date("2026-11-27T10:00:00Z"),
      }), // leaves in it
      member(a.shop.id, new Date("2026-11-25T10:00:00Z")),
      member(a.shop.id, new Date("2026-11-29T10:00:00Z"), {
        leftAt: new Date("2026-11-29T18:00:00Z"),
      }),
    ]);
    const report = await loadAnalytics(a.scope, 7, NOW);
    expect(report.days.map((d) => d.members)).toEqual([2, 3, 3, 2, 2, 2, 2]);
    expect(report.days.map((d) => d.joins)).toEqual([0, 1, 0, 0, 0, 1, 0]);
    expect(report.days.map((d) => d.leaves)).toEqual([0, 0, 0, 1, 0, 1, 0]);
    expect(report.summary).toMatchObject({
      membersStart: 2,
      membersEnd: 2,
      joins: 2,
      growthPercent: 0,
    });
  });

  it("[P2-07] a new shop: every day present, all zeros, no NaN", async () => {
    const a = await shopWithOwner();
    const report = await loadAnalytics(a.scope, 90, NOW);
    expect(report.days).toHaveLength(90);
    expect(
      report.days.every((d) => d.visits === 0 && d.repeatPercent === 0 && d.members === 0),
    ).toBe(true);
    expect(report.summary).toMatchObject({
      visits: 0,
      repeatPercent: 0,
      gold: 0,
      growthPercent: null,
    });
  });
});

describe("[P2-07] shop_repeat_visitors definer (0049) walls", () => {
  const call = (scope: Parameters<typeof withScope>[0], from: string, to: string) =>
    withScope(scope, (q) =>
      q.execute(
        sql`SELECT * FROM public.shop_repeat_visitors(${from}::timestamptz, ${to}::timestamptz)`,
      ),
    ).then(
      (rows) => [...rows],
      (e: unknown) => {
        const err = e as { code?: string; cause?: { code?: string } };
        return err.cause?.code ?? err.code ?? "error";
      },
    );

  it("[P2-07] the team (owner, staff) gets counts only; outsiders, customers and bad ranges are refused", async () => {
    const a = await shopWithOwner();
    const [staff, outsider] = await Promise.all([makeUser(), makeUser()]);
    await makeStaff(a.shop.id, staff.id, "staff");
    const m = await member(a.shop.id, new Date("2026-11-01T10:00:00Z"));
    await ledgerAt(a.shop.id, [
      { type: "earn", points: 10, membershipId: m.id, at: new Date("2026-11-20T10:00:00Z") },
    ]);
    const from = "2026-11-19T00:00:00Z";
    const to = "2026-11-26T00:00:00Z";
    const staffScope = mintShopScope({ userId: staff.id, shopId: a.shop.id, role: "staff" });
    for (const scope of [a.scope, staffScope]) {
      expect(await call(scope, from, to)).toEqual(
        expect.arrayContaining([
          { day: "2026-11-20", visitors: 1, returning_visitors: 0 },
          { day: null, visitors: 1, returning_visitors: 0 },
        ]),
      );
    }
    // Not on the team (a scope minted for a shop they don't work at): 42501.
    const fake = mintShopScope({ userId: outsider.id, shopId: a.shop.id, role: "owner" });
    expect(await call(fake, from, to)).toBe("42501");
    expect(await call(mintCustomerScope({ userId: outsider.id }), from, to)).toBe("42501");
    // Bad ranges: reversed, empty, over 92 days.
    expect(await call(a.scope, to, from)).toBe("22023");
    expect(await call(a.scope, from, from)).toBe("22023");
    expect(await call(a.scope, "2026-08-01T00:00:00Z", to)).toBe("22023");
  });
});

describe("[P2-07] top customers (owner only)", () => {
  it("[P2-07] the owner gets the period's most frequent visitors with names; staff are refused", async () => {
    const a = await shopWithOwner();
    const b = await shopWithOwner();
    const staff = await makeUser();
    await makeStaff(a.shop.id, staff.id, "staff");
    const joined = new Date("2026-10-01T10:00:00Z");
    const [ana, ben, cat] = await Promise.all([
      member(a.shop.id, joined, { name: "Ana Silva" }),
      member(a.shop.id, joined, { name: "Ben Okafor" }),
      member(a.shop.id, joined, { name: "Cat Jones" }),
    ]);
    const intruder = await member(b.shop.id, joined, { name: "Other Shop" });
    const at = (d: number) => new Date(Date.parse("2026-11-28T10:00:00Z") + d * 60_000);
    await ledgerAt(a.shop.id, [
      { type: "earn", points: 10, membershipId: ben.id, at: at(0) },
      { type: "earn", points: 10, membershipId: ben.id, at: at(1) },
      { type: "earn", points: 50, membershipId: ana.id, at: at(2) },
      { type: "earn", points: 50, membershipId: ana.id, at: at(3) },
      { type: "earn", points: 10, membershipId: cat.id, at: at(4) },
      { type: "earn", points: 10, membershipId: cat.id, at: new Date("2026-10-15T10:00:00Z") }, // outside 7 days
    ]);
    await ledgerAt(b.shop.id, [
      ...Array.from({ length: 5 }, (_, i) => ({
        type: "earn" as const,
        points: 10,
        membershipId: intruder.id,
        at: at(10 + i),
      })),
    ]);
    const asOwner = await loadPrincipal({
      userId: a.owner.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const top = await runAsPrincipal(asOwner, () => loadTopCustomers(a.shop.id, 7, NOW));
    expect(top.map((t) => [t.name, t.visits, t.gold])).toEqual([
      ["Ana Silva", 2, 100],
      ["Ben Okafor", 2, 20],
      ["Cat Jones", 1, 10],
    ]);
    expect(top.every((t) => t.memberId !== null && !t.erased && !t.left)).toBe(true);

    const asStaff = await loadPrincipal({
      userId: staff.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const refused = await runAsPrincipal(asStaff, () => loadTopCustomers(a.shop.id, 7, NOW)).catch(
      (e: unknown) => e,
    );
    expect(isAppError(refused) && refused.code).toBe("FORBIDDEN");
  });
});

describe("[P2-07] analytics CSV route", () => {
  const get = (shopId: string, query = "") =>
    downloadAnalyticsCsv(
      new Request(`http://localhost:3100/api/shops/${shopId}/analytics${query}`),
      shopId,
    );

  it("[P2-07] owner and staff get the range as CSV: aggregate columns only, one row per day", async () => {
    const a = await shopWithOwner();
    const b = await shopWithOwner();
    const staff = await makeUser();
    await makeStaff(a.shop.id, staff.id, "staff");
    const m = await member(a.shop.id, new Date(Date.now() - 3 * DAY), { name: "Dana Private" });
    await ledgerAt(a.shop.id, [
      { type: "earn", points: 30, membershipId: m.id, at: new Date(Date.now() - todayAgo(60_000)) },
    ]);
    const asStaff = await loadPrincipal({
      userId: staff.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    await runAsPrincipal(asStaff, async () => {
      const res = await get(a.shop.id, "?range=7");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("content-disposition")).toMatch(
        /^attachment; filename="moz-analytics-7-days-\d{4}-\d{2}-\d{2}\.csv"$/,
      );
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      // The UTF-8 BOM (Excel); Response.text() would strip it, so read the bytes.
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = new TextDecoder().decode(bytes);
      const lines = text.trimEnd().split("\r\n");
      expect(lines[0]).toBe(ANALYTICS_CSV_COLUMNS.join(","));
      expect(lines).toHaveLength(8);
      expect(lines.at(-1)).toMatch(/^\d{4}-\d{2}-\d{2},1,1,0,0,30,0,0,0,0,1$/);
      // No person's data anywhere in the file.
      expect(text).not.toContain("Dana");
      expect(text).not.toContain(m.id);

      // An unknown range is the default 30 days; another shop is refused; a malformed id is a 404.
      expect(
        (await (await get(a.shop.id, "?range=365")).text()).trimEnd().split("\r\n"),
      ).toHaveLength(31);
      expect((await get(b.shop.id)).status).toBe(403);
      expect((await get("not-a-shop")).status).toBe(404);
    });
  });

  it("[P2-07] the CSV limits answer 429 with Retry-After (per IP, then per user); no range is 30 days; a fault is rethrown", async () => {
    const a = await shopWithOwner();
    const asOwner = await loadPrincipal({
      userId: a.owner.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const spend = async (spec: { key: string; max: number; windowSec: number }) => {
      for (let i = 0; i < spec.max; i++) await limit({ ...spec, onError: "closed" });
    };
    await runAsPrincipal(asOwner, async () => {
      // No range: the default 30 days.
      expect((await (await get(a.shop.id)).text()).trimEnd().split("\r\n")).toHaveLength(31);

      // Per IP (before the role check): an address that has spent its minute is refused.
      const ip = `203.0.113.${String(Math.floor(Math.random() * 250) + 1)}`;
      const spec = ipLimit("analytics-csv", ip, ANALYTICS_CSV_LIMITS.ip);
      expect(spec).not.toBeNull();
      if (spec) await spend(spec);
      const byIp = await downloadAnalyticsCsv(
        new Request(`http://localhost:3100/api/shops/${a.shop.id}/analytics`, {
          headers: { "x-forwarded-for": ip },
        }),
        a.shop.id,
      );
      expect(byIp.status).toBe(429);
      expect(Number(byIp.headers.get("retry-after"))).toBeGreaterThan(0);

      // Per user: the owner's own minute spent.
      await spend({ key: userKey("analytics-csv", a.owner.id), ...ANALYTICS_CSV_LIMITS.user });
      const byUser = await get(a.shop.id, "?range=7");
      expect(byUser.status).toBe(429);
      expect(Number(byUser.headers.get("retry-after"))).toBeGreaterThan(0);
    });

    // Anything that isn't an AppError is not turned into an answer: it is rethrown (Next's 500 + Sentry).
    const b = await shopWithOwner();
    const asB = await loadPrincipal({
      userId: b.owner.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    fault.error = new Error("db down");
    await runAsPrincipal(asB, async () => {
      await expect(get(b.shop.id)).rejects.toThrow("db down");
    });
  });
});
