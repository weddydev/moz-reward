import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/email/weekly-unsubscribe/route";
import type { ShopId } from "@/lib/brand";
import { addDays, londonDate } from "@/lib/time";
import { weeklyEmailWeek } from "@/lib/weekly-owner-email";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, shops, shopStaff, users } from "@/server/db/schema";
import { env } from "@/server/env";
import type { EmailMessage } from "@/server/integrations/email";
import { transaction } from "@/server/repos/_base";
import { insertWeeklyEmails } from "@/server/repos/weekly-owner-emails";
import { ratelimitRedis } from "@/server/security/rate-limit";
import { mintUnsubscribeToken, verifyUnsubscribeToken } from "@/server/security/unsubscribe-token";
import { sendWeeklyOwnerEmail } from "@/server/services/weekly-owner-email-job";
import {
  WEEKLY_UNSUBSCRIBE_LIMITS,
  weeklyUnsubscribeByToken,
  weeklyUnsubscribePreview,
} from "@/server/services/weekly-unsubscribe";
import {
  makeShop,
  makeStaff,
  makeUser,
  setShopPlan,
  setShopStatus,
} from "@/server/testing/factories";
import { chunkedBody } from "../support/chunked-body";

/**
 * The weekly owner email's one-click unsubscribe against the real database, RLS and limiter (plan
 * `docs/plans/weekly-unsubscribe.md`, acceptance criterion 2). The route handlers are called directly with the
 * request a mailbox provider sends (RFC 8058: POST to the List-Unsubscribe URL, body `List-Unsubscribe=One-Click`).
 */

const PATH = "/api/email/weekly-unsubscribe";
/** One urlencoded field (built from parts: a literal `name=value` looks like a key to the secret scanner). */
const field = (name: string, value: string): string => [name, value].join("=");
const ONE_CLICK = field("List-Unsubscribe", "One-Click");

afterEach(() => {
  vi.restoreAllMocks();
});

async function shopWithOwner(over: Parameters<typeof makeShop>[0] = {}) {
  const shop = await makeShop(over);
  const owner = await makeUser({ password: null });
  await makeStaff(shop.id, owner.id, "owner");
  return { shop, owner, token: mintUnsubscribeToken({ shopId: shop.id, userId: owner.id }) };
}

const url = (token: string | null): string =>
  `${env().APP_URL}${PATH}${token === null ? "" : `?token=${encodeURIComponent(token)}`}`;

/** The provider's POST: urlencoded by default (Gmail), or multipart (some providers). */
function post(
  token: string | null,
  body: string = ONE_CLICK,
  type = "application/x-www-form-urlencoded",
): Request {
  return new Request(url(token), { method: "POST", headers: { "content-type": type }, body });
}

function multipart(token: string, fields: Record<string, string>): Request {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return new Request(url(token), { method: "POST", body: form });
}

const weeklyEmail = async (shopId: ShopId): Promise<boolean> => {
  const [row] = await db()
    .select({ on: shops.weeklyEmail, requests: shops.notifyRequests })
    .from(shops)
    .where(eq(shops.id, shopId));
  return row?.on ?? false;
};

const audits = (shopId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.entityId, shopId), eq(auditLogs.action, "shop.settings.notifications")),
    );

describe("[P3-12] weekly email one-click unsubscribe (RFC 8058 POST)", () => {
  it("[P3-12] turns only weekly_email off, with one audit row as the token's owner; a repeat writes nothing", async () => {
    const { shop, owner, token } = await shopWithOwner();
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("private, no-store");

    const [row] = await db().select().from(shops).where(eq(shops.id, shop.id));
    expect(row?.weeklyEmail).toBe(false);
    expect([row?.notifyRequests, row?.notifyOwnerApprovals, row?.notifyFeedback]).toEqual([
      true,
      true,
      true,
    ]);
    const [entry, ...more] = await audits(shop.id);
    expect(more).toHaveLength(0);
    expect(entry?.actorId).toBe(owner.id);
    expect(entry?.actorRole).toBe("shop:owner");
    expect(entry?.meta).toEqual({ weeklySummary: false, via: "one-click" });

    const again = await POST(post(token));
    expect(again.status).toBe(200);
    expect(await audits(shop.id)).toHaveLength(1);
  });

  it("[P3-12] works on a plan-restricted (read-only) shop: opting out is never plan-gated", async () => {
    const { shop, token } = await shopWithOwner();
    await setShopPlan(shop.id, {
      type: "monthly",
      expiresOn: addDays(londonDate(new Date()), -10),
    });
    await setShopStatus(shop.id, "restricted");
    expect((await POST(post(token))).status).toBe(200);
    expect(await weeklyEmail(shop.id)).toBe(false);
  });

  it("[P3-12] an ex-owner, a demoted owner, a blocked and an erased account all get the same 400, nothing changes", async () => {
    // A shop must keep an active owner (shop_staff_last_owner): each of these gets a second owner first.
    const withSecondOwner = async () => {
      const t = await shopWithOwner();
      await makeStaff(t.shop.id, (await makeUser({ password: null })).id, "owner");
      return t;
    };
    const removed = await withSecondOwner();
    await db().delete(shopStaff).where(eq(shopStaff.userId, removed.owner.id));
    const demoted = await withSecondOwner();
    await db()
      .update(shopStaff)
      .set({ role: "staff" })
      .where(eq(shopStaff.userId, demoted.owner.id));
    const inactive = await withSecondOwner();
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(eq(shopStaff.userId, inactive.owner.id));
    const blocked = await shopWithOwner();
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.owner.id));
    const erased = await shopWithOwner();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.owner.id));

    const bodies = new Set<string>();
    for (const t of [removed, demoted, inactive, blocked, erased]) {
      const res = await POST(post(t.token));
      expect(res.status).toBe(400);
      bodies.add(await res.text());
      expect(await weeklyEmail(t.shop.id)).toBe(true);
      expect(await audits(t.shop.id)).toHaveLength(0);
      expect(await weeklyUnsubscribePreview(t.token)).toBeNull();
    }
    // A forged and an expired token answer exactly the same.
    const { shop, owner } = await shopWithOwner();
    const old = new Date(Date.now() - 61 * 24 * 3600 * 1000);
    const real = mintUnsubscribeToken({ shopId: shop.id, userId: owner.id });
    // About 1 real token in 1,024 ends in "AA" already (KI-278).
    const forged = real.slice(0, -2) + (real.endsWith("AA") ? "BB" : "AA");
    for (const bad of [
      forged,
      mintUnsubscribeToken({ shopId: shop.id, userId: owner.id }, old),
      "",
    ]) {
      const res = await POST(post(bad));
      expect(res.status).toBe(400);
      bodies.add(await res.text());
    }
    expect((await POST(post(null))).status).toBe(400);
    expect(bodies.size).toBe(1);
    expect(await weeklyEmail(shop.id)).toBe(true);
  });

  it("[P3-12] a token for shop A never changes shop B, even when its owner owns both", async () => {
    const a = await shopWithOwner();
    const b = await makeShop();
    await makeStaff(b.id, a.owner.id, "owner");
    expect((await POST(post(a.token))).status).toBe(200);
    expect(await weeklyEmail(a.shop.id)).toBe(false);
    expect(await weeklyEmail(b.id)).toBe(true);
  });

  it("[P3-12] multipart and urlencoded bodies; a wrong field, value, extra field, type or a > 1 KB body is a 400", async () => {
    const viaMultipart = await shopWithOwner();
    expect(
      (await POST(multipart(viaMultipart.token, { "List-Unsubscribe": "One-Click" }))).status,
    ).toBe(200);
    expect(await weeklyEmail(viaMultipart.shop.id)).toBe(false);

    const { shop, token } = await shopWithOwner();
    for (const req of [
      post(token, field("List-Unsubscribe", "one-click")),
      post(token, field("Unsubscribe", "One-Click")),
      post(token, `${ONE_CLICK}&x=1`),
      post(token, `${ONE_CLICK}&${ONE_CLICK}`),
      post(token, ""),
      post(token, ONE_CLICK, "text/plain"),
      post(token, JSON.stringify({ "List-Unsubscribe": "One-Click" }), "application/json"),
      post(token, `${ONE_CLICK}&pad=${"x".repeat(1100)}`),
      multipart(token, { "List-Unsubscribe": "One-Click", extra: "1" }),
    ]) {
      expect((await POST(req)).status).toBe(400);
    }
    expect(await weeklyEmail(shop.id)).toBe(true);
  });

  it("[P5-14] a body that declares no length is refused at 1 KB, not read whole: a 400 like any bad body", async () => {
    const { shop, token } = await shopWithOwner();
    const big = chunkedBody(100_000, { prefix: `${ONE_CLICK}&pad=` });
    const res = await POST(
      new Request(url(token), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        ...big.init,
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "INVALID", message: "This link no longer works." },
    });
    expect(big.sent()).toBe(2 * 1024);
    expect(await weeklyEmail(shop.id)).toBe(true);
  });

  it("[P3-12] limiter down: 503 with Retry-After, nothing written (fail closed)", async () => {
    const { shop, token } = await shopWithOwner();
    // The shared limiter runs on its own `ratelimit` connection since P2-16 (rate-limit.ts).
    vi.spyOn(ratelimitRedis(), "eval").mockRejectedValueOnce(new Error("redis down"));
    const res = await POST(post(token));
    expect(res.status).toBe(503);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await weeklyEmail(shop.id)).toBe(true);
  });

  it("[P3-12] the per-shop limit (valid tokens) and the per-IP limit (bad tokens) answer 429 past their max", async () => {
    const { token } = await shopWithOwner();
    const ip = `203.0.113.${String(Math.floor(Math.random() * 200) + 20)}`;
    for (let i = 0; i < WEEKLY_UNSUBSCRIBE_LIMITS.perShop.max; i++) {
      expect(await weeklyUnsubscribeByToken(token, ip)).toBe("done");
    }
    await expect(weeklyUnsubscribeByToken(token, ip)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });

    const badIp = `198.51.100.${String(Math.floor(Math.random() * 200) + 20)}`;
    for (let i = 0; i < WEEKLY_UNSUBSCRIBE_LIMITS.invalidPerIp.max; i++) {
      expect(await weeklyUnsubscribeByToken("nope", badIp)).toBe("invalid");
    }
    await expect(weeklyUnsubscribeByToken("nope", badIp)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });
});

describe("[P3-14] a token minted before the owner turned the email back on is dead (FOLLOWUPS LOW 2)", () => {
  const enabledAt = async (shopId: ShopId): Promise<Date | null> => {
    const [row] = await db()
      .select({ at: shops.weeklyEmailEnabledAt })
      .from(shops)
      .where(eq(shops.id, shopId));
    return row?.at ?? null;
  };
  const setWeekly = (shopId: ShopId, on: boolean) =>
    db().update(shops).set({ weeklyEmail: on }).where(eq(shops.id, shopId));

  it("[P3-14] after Settings turns it back on, an older mail's token gets the same 400 and changes nothing; a newer one works", async () => {
    const { shop, owner } = await shopWithOwner();
    const old = mintUnsubscribeToken(
      { shopId: shop.id, userId: owner.id },
      new Date(Date.now() - 3600_000),
    );
    expect((await POST(post(old))).status).toBe(200);
    expect(await weeklyEmail(shop.id)).toBe(false);

    await setWeekly(shop.id, true);
    const refused = await POST(post(old));
    expect(refused.status).toBe(400);
    expect(await refused.text()).toBe(await (await POST(post("v1.bad"))).text());
    expect(await weeklyEmail(shop.id)).toBe(true);
    expect(await audits(shop.id)).toHaveLength(1);
    expect(await weeklyUnsubscribePreview(old)).toBeNull();
    expect(await weeklyUnsubscribeByToken(old, "203.0.113.9")).toBe("invalid");

    const fresh = mintUnsubscribeToken({ shopId: shop.id, userId: owner.id });
    expect(await weeklyUnsubscribePreview(fresh)).toEqual({ shopName: shop.name, stopped: false });
    expect((await POST(post(fresh))).status).toBe(200);
    expect(await weeklyEmail(shop.id)).toBe(false);
  });

  it("[P3-14] replays of a dead older token don't use up the owner's fresh link's limit (security review L1)", async () => {
    const { shop, owner } = await shopWithOwner();
    const old = mintUnsubscribeToken(
      { shopId: shop.id, userId: owner.id },
      new Date(Date.now() - 3600_000),
    );
    const ip = "203.0.113.17";
    expect(await weeklyUnsubscribeByToken(old, ip)).toBe("done");
    await setWeekly(shop.id, true);
    // The old token's bucket fills up (each replay is refused, then 429)…
    for (let i = 1; i < WEEKLY_UNSUBSCRIBE_LIMITS.perShop.max; i++) {
      expect(await weeklyUnsubscribeByToken(old, ip)).toBe("invalid");
    }
    await expect(weeklyUnsubscribeByToken(old, ip)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    // …and the owner's link from this week's mail still works.
    const fresh = mintUnsubscribeToken({ shopId: shop.id, userId: owner.id });
    expect(await weeklyUnsubscribeByToken(fresh, ip)).toBe("done");
    expect(await weeklyEmail(shop.id)).toBe(false);
  });

  it("[P3-14] weekly_email_enabled_at is kept by the database: set only on off → on, never written directly", async () => {
    const { shop } = await shopWithOwner();
    expect(await enabledAt(shop.id)).toBeNull();
    await setWeekly(shop.id, true); // already on: not a re-enable
    expect(await enabledAt(shop.id)).toBeNull();
    await setWeekly(shop.id, false);
    expect(await enabledAt(shop.id)).toBeNull();
    await setWeekly(shop.id, true);
    const first = await enabledAt(shop.id);
    expect(first).toBeInstanceOf(Date);
    // A re-save of "on" (a stale tab) keeps the date, so mails sent since still unsubscribe.
    await setWeekly(shop.id, true);
    expect(await enabledAt(shop.id)).toEqual(first);
    // A direct write (any role) keeps the stored value.
    await db()
      .update(shops)
      .set({ weeklyEmailEnabledAt: new Date("2020-01-01T00:00:00Z") })
      .where(eq(shops.id, shop.id));
    expect(await enabledAt(shop.id)).toEqual(first);
    const inserted = await makeShop({ weeklyEmailEnabledAt: new Date() });
    expect(inserted.weeklyEmailEnabledAt).toBeNull();
  });
});

describe("[P3-12] weekly email unsubscribe link (GET) and confirm page preview", () => {
  it("[P3-12] GET never writes: a 303 to the page on APP_URL, the token kept only when well-shaped", async () => {
    const { shop, token } = await shopWithOwner();
    const res = GET(new Request(url(token)));
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location") ?? "");
    expect(to.origin).toBe(new URL(env().APP_URL).origin);
    expect(to.pathname).toBe("/email/weekly-unsubscribe");
    expect(to.searchParams.get("token")).toBe(token);
    expect(await weeklyEmail(shop.id)).toBe(true);

    for (const bad of ["https://evil.example/", "//evil.example", "v1.x\r\nSet-Cookie: a=b"]) {
      const r = GET(new Request(url(bad)));
      const loc = new URL(r.headers.get("location") ?? "");
      expect(loc.origin).toBe(new URL(env().APP_URL).origin);
      expect(loc.search).toBe("");
    }
  });

  it("[P3-12] the preview shows the shop's name only for a live owner's valid token", async () => {
    const { shop, token } = await shopWithOwner({ name: "Brew & Bloom" });
    expect(await weeklyUnsubscribePreview(token)).toEqual({ shopName: shop.name, stopped: false });
    expect(await weeklyUnsubscribePreview("v1.bad")).toBeNull();
    expect(await weeklyUnsubscribePreview(undefined)).toBeNull();
  });

  it("[P3-14] the preview names the shop as the email does: its trading name when set (P3-D close L1)", async () => {
    const { token } = await shopWithOwner({
      name: "Bloom Trading Ltd",
      tradingName: "Brew & Bloom",
    });
    expect(await weeklyUnsubscribePreview(token)).toEqual({
      shopName: "Brew & Bloom",
      stopped: false,
    });
    const blank = await shopWithOwner({ name: "Bloom Trading Ltd", tradingName: "  " });
    expect(await weeklyUnsubscribePreview(blank.token)).toEqual({
      shopName: "Bloom Trading Ltd",
      stopped: false,
    });
  });

  it("[P3-14] after the stop, the same link's preview says it is already off (QA Q6: a refresh doesn't ask again)", async () => {
    const { shop, token } = await shopWithOwner({ name: "Brew & Bloom" });
    expect(await weeklyUnsubscribeByToken(token, "203.0.113.9")).toBe("done");
    expect(await weeklyUnsubscribePreview(token)).toEqual({ shopName: shop.name, stopped: true });
  });
});

describe("[P3-12] the weekly owner email carries the one-click headers and a token for its owner", () => {
  it("[P3-12] each send mints a token that verifies to that shop and owner; headers point at the endpoint", async () => {
    const { shop, owner } = await shopWithOwner();
    const SYSTEM = systemScope("weekly unsubscribe tests");
    const now = new Date("2026-10-26T09:00:00Z");
    const week = weeklyEmailWeek(now);
    await transaction(SYSTEM, (tx) => insertWeeklyEmails(SYSTEM, tx, week, [shop.id]));
    const sent: EmailMessage[] = [];
    const result = await sendWeeklyOwnerEmail(
      SYSTEM,
      { shopId: shop.id, userId: owner.id, weekOf: week.weekOf },
      {
        now,
        deliver: (m) => {
          sent.push(m);
          return Promise.resolve({ via: "smtp" as const });
        },
        counts: () => Promise.resolve({ sentToday: 0, weeklyToday: 0 }),
      },
    );
    expect(result).toBe("sent");
    const headers = sent[0]?.headers ?? {};
    expect(headers["List-Unsubscribe-Post"]).toBe(ONE_CLICK);
    const m = /^<(.+)>$/.exec(headers["List-Unsubscribe"] ?? "");
    const target = new URL(m?.[1] ?? "");
    expect(`${target.origin}${target.pathname}`).toBe(`${new URL(env().APP_URL).origin}${PATH}`);
    expect(verifyUnsubscribeToken(target.searchParams.get("token"), now)).toEqual({
      shopId: shop.id,
      userId: owner.id,
      issuedAtSec: Math.floor(now.getTime() / 1000),
    });
    expect(sent[0]?.html).toContain(`/email/weekly-unsubscribe?token=`);
  });
});
