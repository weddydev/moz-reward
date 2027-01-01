import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { POST as reviewHelpRoute } from "@/app/api/me/review-help/route";
import { newId } from "@/lib/id";
import { REVIEW_SHOP_ID, REVIEW_USER_ID } from "@/server/auth/review-account";
import { requireCustomer } from "@/server/authz";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintShopScope } from "@/server/authz/scope";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import type { customerProfiles } from "@/server/db/schema";
import {
  auditLogs,
  contentSettings,
  featureFlags,
  feedback,
  memberships,
  outbox,
  pointRequests,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { draftWriter } from "@/server/integrations/ai/draft-writer";
import type { DraftAnswer } from "@/server/integrations/ai/types";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { listOwnOffersPromptShops } from "@/server/repos/memberships";
import { limiterRedis } from "@/server/security/rate-limit";
import { approveRequest } from "@/server/services/approvals";
import { reviewHelpFor } from "@/server/services/review-help";
import { takeDailyDraft } from "@/server/services/review-help-limit";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { ensureReviewAccount } from "@/server/testing/review";
import { scanKeys } from "../support/redis-keys";

/** P3-02 / P3-02b: `POST /api/me/review-help` end to end with the built-in writer (plan §2; design check HIGH-1). */
const FLAG = "ai_review_help";
const DAILY = "review_help_daily_per_user";
const RATINGS = [1, 2, 3, 4, 5];
const NO_DRAFT = "We couldn't write a draft. You can type your own.";
const ADULT = { isAdultConfirmed: true, adultConfirmedAt: new Date("2026-11-01T12:00:00Z") };

/** Set per test: vitest restores every spy between tests. */
let writer: MockInstance<typeof draftWriter.draft>;

async function askForDraft(body: object) {
  const res = await reviewHelpRoute(
    new Request("http://localhost:3100/api/me/review-help", {
      method: "POST",
      headers: { "content-type": "application/json", origin: new URL(env().APP_URL).origin },
      body: JSON.stringify(body),
    }),
  );
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const answer = (await res.json()) as { data?: unknown };
  return res.ok ? { ok: true, ...answer } : answer;
}

async function member(
  over: { shopId?: string; profile?: Partial<typeof customerProfiles.$inferInsert> } = {},
) {
  const shopId = over.shopId ?? (await makeShop({ status: "active" })).id;
  const user = await makeUser();
  await makeCustomerProfile(user.id, { ...ADULT, ...over.profile });
  const membership = await makeMembership(user.id, shopId);
  const principal = await loadPrincipal({
    userId: user.id,
    mfaVerified: false,
    sessionCreatedAt: new Date(),
  });
  const draft = (input: object = {}) =>
    runAsPrincipal(principal, () =>
      askForDraft({ shopId, stars: 4, chips: ["long-wait"], note: "", ...input }),
    );
  return { shopId, membership, principal, draft };
}

const refused = (code: string, message?: string) => ({
  ok: false,
  error: message ? { code, message } : { code },
});

beforeEach(async () => {
  writer = vi.spyOn(draftWriter, "draft");
  const old = await scanKeys(env().REDIS_URL, `${env().REDIS_KEY_PREFIX}review-help:*`);
  if (old.length > 0) await limiterRedis().del(...old);
  await db()
    .insert(featureFlags)
    .values({ key: FLAG, enabled: true, description: "Review help" })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
  await db().delete(contentSettings).where(eq(contentSettings.key, DAILY));
});

it("[P3-02] 18+ members get the button, others the age question, while the flag is on", async () => {
  const adult = await member();
  const minor = await member({ profile: { isAdultConfirmed: false, adultConfirmedAt: null } });
  const offered = (m: typeof adult, shopId = m.shopId) =>
    runAsPrincipal(m.principal, async () =>
      reviewHelpFor(await requireCustomer(m.principal), shopId),
    );
  expect(await offered(adult)).toBe("on");
  expect(await offered(minor)).toBe("ask-age");
  expect(await offered(adult, minor.shopId)).toBe("off");
  await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
  expect(await offered(adult)).toBe("off");
  expect(await offered(minor)).toBe("off");
});

it("[P5-13] W7: Google's review account is offered neither review help nor a shop's offers, both of which refuse it", async () => {
  await ensureReviewAccount();
  const scope = mintCustomerScope({ userId: REVIEW_USER_ID });
  expect(await reviewHelpFor(scope, REVIEW_SHOP_ID)).toBe("off");
  expect(await listOwnOffersPromptShops(scope, { limit: 3 })).toEqual([]);
  expect(await listOwnOffersPromptShops(scope, { limit: 1, shopId: REVIEW_SHOP_ID })).toEqual([]);
});

describe("[P3-02b] a draft", () => {
  it("[P3-02b] is written from the stars, the chip labels and the note as given; ratings 1–5 differ only in N", async () => {
    for (const stars of RATINGS) {
      const m = await member();
      const note = "The tea was cold";
      expect(await m.draft({ stars, note })).toEqual({
        ok: true,
        data: { draft: `${String(stars)} out of 5. The wait was long. The tea was cold` },
      });
      expect(writer).toHaveBeenLastCalledWith({ stars, chips: ["Long wait"], note });
    }
  });

  it("[P3-02b] stays within 500 characters for a note that normalising makes longer", async () => {
    const m = await member();
    const answer = (await m.draft({ chips: [], note: "\ufdfa".repeat(500) })) as {
      data?: { draft: string };
    };
    expect(answer.data?.draft).toBeTruthy();
    expect(answer.data?.draft.length).toBeLessThanOrEqual(500);
  });

  it("[P3-02] still comes back when the flag goes off while it is written; the next is refused", async () => {
    const m = await member();
    writer.mockImplementationOnce(async () => {
      await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
      return { text: "Slow today." };
    });
    expect(await m.draft()).toEqual({ ok: true, data: { draft: "Slow today." } });
    expect(await m.draft()).toMatchObject(refused("UNAVAILABLE"));
    expect(writer).toHaveBeenCalledTimes(1);
  });

  it("[P3-02b] the filter runs on the whole draft, whatever wrote it", async () => {
    const m = await member();
    expect(await m.draft({ note: "see evil.co/x or mail me@x.co.uk ‮now" })).toEqual({
      ok: true,
      data: { draft: "4 out of 5. The wait was long. see or mail now" },
    });
    writer.mockResolvedValueOnce({ text: "<b>Slow</b> today, see evil.co/x ‮now" });
    expect(await m.draft()).toEqual({ ok: true, data: { draft: "Slow today, see now" } });
  });

  it("[P3-02] is stored nowhere and reaches no log line", async () => {
    const m = await member();
    const count = () =>
      Promise.all([db().$count(feedback), db().$count(outbox), db().$count(auditLogs)]);
    const before = await count();
    const lines: unknown[] = [];
    const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(log(), level).mockImplementation((...args: unknown[]) => void lines.push(args)),
    );
    const note = "zebrafish on the counter";
    expect(await m.draft({ note })).toMatchObject({ ok: true });
    writer.mockResolvedValueOnce({ text: "" });
    expect(await m.draft({ note })).toMatchObject({ ok: false });
    for (const spy of spies) spy.mockRestore();
    expect(lines).toHaveLength(0);
    expect(await count()).toEqual(before);
  });

  it("[P3-02b] an empty draft gives the same friendly line for ratings 1–5", async () => {
    writer.mockResolvedValue({ text: "https://evil.co/x [name]" });
    for (const stars of RATINGS) {
      const m = await member();
      expect(await m.draft({ stars })).toMatchObject(refused("UNAVAILABLE", NO_DRAFT));
    }
    expect(writer).toHaveBeenCalledTimes(5);
  });
});

describe("[P3-02] refused before a draft is written", () => {
  it("[P3-02] a member who hasn't confirmed they are 18+, for ratings 1–5", async () => {
    const never = await member({ profile: { isAdultConfirmed: false, adultConfirmedAt: null } });
    const undated = await member({ profile: { adultConfirmedAt: null } });
    const notAdult = "Review help is only for customers who have confirmed they are 18 or over.";
    for (const stars of RATINGS)
      for (const m of [never, undated])
        expect(await m.draft({ stars, note: "Cold tea" })).toMatchObject(
          refused("FORBIDDEN", notAdult),
        );
    expect(writer).not.toHaveBeenCalled();
  });

  it("[P3-02] stars alone, a blank note, or a note the filter leaves empty", async () => {
    const m = await member();
    for (const note of ["", " \n\u200b", "07700 900123", "https://evil.co/x"])
      expect(await m.draft({ chips: [], note })).toMatchObject(refused("VALIDATION"));
    expect(writer).not.toHaveBeenCalled();
  });

  it("[P3-02] a malformed chip, a note over 500 characters, 0 or 6 stars, an extra field", async () => {
    const m = await member();
    const bad = [
      { chips: ["Free text"] },
      { note: "x".repeat(501) },
      { stars: 0 },
      { stars: 6 },
      { membershipId: m.membership.id },
    ];
    for (const input of bad) expect(await m.draft(input)).toMatchObject(refused("VALIDATION"));
    expect(writer).not.toHaveBeenCalled();
    expect(await m.draft({ note: "x".repeat(500) })).toMatchObject({ ok: true });
  });

  it("[P3-02] a non-member, a member who left, another shop's member and a suspended shop", async () => {
    const shop = await makeShop({ status: "active" });
    const elsewhere = await member();
    expect(await elsewhere.draft({ shopId: shop.id })).toMatchObject(refused("FORBIDDEN"));
    expect(await elsewhere.draft({ shopId: newId() })).toMatchObject(refused("FORBIDDEN"));
    const left = await member({ shopId: shop.id });
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, left.membership.id));
    expect(await left.draft()).toMatchObject(refused("FORBIDDEN"));
    const away = await member({ shopId: (await makeShop({ status: "suspended" })).id });
    expect(await away.draft()).toMatchObject(refused("FORBIDDEN"));
    expect(writer).not.toHaveBeenCalled();
  });

  it("[P3-02b] the flag off", async () => {
    const m = await member();
    await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
    expect(await m.draft()).toMatchObject(
      refused("UNAVAILABLE", "Review help is off right now. You can type your own."),
    );
    expect(writer).not.toHaveBeenCalled();
  });
});

describe("[P3-02b] drafts per customer per UK day (design check HIGH-1)", () => {
  it("[P3-02b] the 6th draft of the day is refused; refusals before the count never use one up", async () => {
    const m = await member();
    const other = await member({ shopId: m.shopId });
    expect(await m.draft({ chips: [] })).toMatchObject(refused("VALIDATION"));
    expect(await m.draft({ shopId: newId() })).toMatchObject(refused("FORBIDDEN"));
    await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
    expect(await m.draft()).toMatchObject(refused("UNAVAILABLE"));
    await db().update(featureFlags).set({ enabled: true }).where(eq(featureFlags.key, FLAG));
    for (let i = 0; i < 5; i++) expect(await m.draft()).toMatchObject({ ok: true });
    expect(await m.draft()).toMatchObject(
      refused("RATE_LIMITED", "You've used review help 5 times today. You can type your own."),
    );
    expect(writer).toHaveBeenCalledTimes(5);
    // Per customer: another member of the same shop still has theirs.
    expect(await other.draft()).toMatchObject({ ok: true });
  });

  it("[P3-02b] the admin owner's number is used; parallel requests can't pass it", async () => {
    await db().insert(contentSettings).values({ key: DAILY, value: 3 });
    const m = await member();
    const answers = await Promise.all(Array.from({ length: 8 }, () => m.draft()));
    expect(answers.filter((a) => "ok" in a && a.ok)).toHaveLength(3);
    expect(answers.filter((a) => !("ok" in a && a.ok))).toEqual(
      Array.from({ length: 5 }, () =>
        refused("RATE_LIMITED", "You've used review help 3 times today. You can type your own."),
      ),
    );
    expect(writer).toHaveBeenCalledTimes(3);
  });

  it("[P3-02b] counted per London day: 23:59:59 and 00:00:00 are different days, also across the clock change", async () => {
    const userId = newId();
    const take = (at: string) => takeDailyDraft(userId, 1, new Date(at));
    await take("2026-03-28T23:59:59Z");
    await expect(take("2026-03-28T23:59:59Z")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    // 29 Mar 2026: clocks go forward at 01:00 GMT; London's midnight was 00:00 GMT.
    await take("2026-03-29T00:00:00Z");
    await take("2026-03-29T23:00:00Z"); // 00:00 BST on 30 Mar
    // 25 Oct 2026: clocks go back; London's midnight is 23:00 GMT the day before.
    await take("2026-10-24T22:59:59Z");
    await take("2026-10-24T23:00:00Z");
    await expect(take("2026-10-25T23:59:59Z")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const keys = await scanKeys(
      env().REDIS_URL,
      `${env().REDIS_KEY_PREFIX}review-help:*:${userId}`,
    );
    expect(keys).toHaveLength(5);
    for (const key of keys) {
      const ttl = await limiterRedis().ttl(key);
      expect(ttl).toBeGreaterThan(47 * 60 * 60);
      expect(ttl).toBeLessThanOrEqual(48 * 60 * 60);
    }
  });

  it("[P3-02b] no counter, no draft: the request fails closed before anything is written", async () => {
    const m = await member();
    const redis = limiterRedis();
    const realEval = redis.eval.bind(redis);
    // Only the day's counter is down (the route's own limiter keeps working).
    const evalSpy = vi
      .spyOn(redis, "eval")
      .mockImplementation((...args: Parameters<typeof redis.eval>) =>
        args.some((a) => typeof a === "string" && a.includes("review-help:"))
          ? Promise.reject(new Error("down"))
          : realEval(...args),
      );
    expect(await m.draft()).toMatchObject(
      refused("UNAVAILABLE", "Review help is off right now. You can type your own."),
    );
    expect(writer).not.toHaveBeenCalled();
    evalSpy.mockRestore();
    expect(await m.draft()).toMatchObject({ ok: true });
  });
});

describe("[P3-02] while a draft is written", () => {
  it("[P3-02] no transaction is open, and an approval for that member commits", async () => {
    const m = await member();
    const ownerUser = await makeUser();
    await makeStaff(m.shopId, ownerUser.id, "owner");
    await makeProgramme(m.shopId, 1_000);
    const [request] = await db()
      .insert(pointRequests)
      .values({
        membershipId: m.membership.id,
        userId: m.membership.userId,
        shopId: m.shopId,
        idempotencyKey: newId(),
        requestedAt: new Date(Date.now() - 60_000),
      })
      .returning({ id: pointRequests.id });

    let answer!: (a: DraftAnswer) => void;
    writer.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const drafting = m.draft();
    await vi.waitFor(() => {
      expect(writer).toHaveBeenCalled();
    });
    const open = await db().execute(
      sql`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
    );
    expect(open).toHaveLength(0);
    const owner = mintShopScope({ userId: ownerUser.id, shopId: m.shopId, role: "owner" });
    const approved = await transaction(owner, (tx) =>
      approveRequest(owner, { requestId: request!.id, amountPence: 450, items: null }, tx),
    );
    expect(approved.outcome).toBe("approved");
    answer({ text: "Slow today." });
    expect(await drafting).toEqual({ ok: true, data: { draft: "Slow today." } });
  });
});
