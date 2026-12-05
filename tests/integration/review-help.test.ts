import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { POST as reviewHelpRoute } from "@/app/api/me/review-help/route";
import { newId } from "@/lib/id";
import { requireCustomer } from "@/server/authz";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintShopScope } from "@/server/authz/scope";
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
import type * as EnvModule from "@/server/env";
import { env } from "@/server/env";
import { fakeAi } from "@/server/integrations/ai";
import { fakeAssistant } from "@/server/integrations/ai/fake";
import type { DraftAnswer } from "@/server/integrations/ai/types";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { approveRequest } from "@/server/services/approvals";
import { offersReviewHelp } from "@/server/services/review-help";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-02: `POST /api/me/review-help` end to end with the fake provider (plan §2). */
const state = vi.hoisted((): { key?: string | undefined } => ({ key: "fake" }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return { ...actual, env: () => ({ ...actual.env(), AI_API_KEY: state.key }) };
});

const FLAG = "ai_review_help";
const CAP = "ai_daily_cap_pence";
const RATINGS = [1, 2, 3, 4, 5];
const NO_DRAFT = "We couldn't write a draft. You can type your own.";
const ADULT = { isAdultConfirmed: true, adultConfirmedAt: new Date("2026-11-01T12:00:00Z") };

/** Set per test: vitest restores every spy between tests. */
let provider: MockInstance<typeof fakeAssistant.draft>;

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
  state.key = "fake";
  provider = vi.spyOn(fakeAssistant, "draft");
  fakeAi.reset();
  const old = await limiterRedis().keys(`${env().REDIS_KEY_PREFIX}ai:*`);
  if (old.length > 0) await limiterRedis().del(...old);
  await db()
    .insert(featureFlags)
    .values({ key: FLAG, enabled: true, description: "AI help" })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
  await db()
    .insert(contentSettings)
    .values({ key: CAP, value: 200, description: "cap" })
    .onConflictDoUpdate({ target: contentSettings.key, set: { value: 200 } });
});
it("[P3-02] the button is offered to 18+ members while the flag is on", async () => {
  const adult = await member();
  const minor = await member({ profile: { isAdultConfirmed: false, adultConfirmedAt: null } });
  const offered = (m: typeof adult, shopId = m.shopId) =>
    runAsPrincipal(m.principal, async () =>
      offersReviewHelp(await requireCustomer(m.principal), shopId),
    );
  expect(await offered(adult)).toBe(true);
  expect(await offered(minor)).toBe(false);
  expect(await offered(adult, minor.shopId)).toBe(false);
  state.key = undefined;
  expect(await offered(adult)).toBe(false);
  state.key = "fake";
  await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
  expect(await offered(adult)).toBe(false);
});

describe("[P3-02] a draft", () => {
  it("[P3-02] sends the stars, the chip labels and the redacted note; nothing else, for ratings 1–5", async () => {
    for (const stars of RATINGS) {
      const m = await member();
      const note = "aisha here, call 07700 900123. The tea was cold";
      expect(await m.draft({ stars, note })).toMatchObject({ ok: true });
      expect(provider).toHaveBeenLastCalledWith({
        stars,
        chips: ["Long wait"],
        note: "[name] here, call [private]. The tea was cold",
      });
    }
  });

  it("[P3-02] sends at most 500 characters of a note that normalising makes longer", async () => {
    const m = await member();
    expect(await m.draft({ note: "\ufdfa".repeat(500) })).toMatchObject({ ok: true });
    const sent = provider.mock.lastCall?.[0].note ?? "";
    expect(sent).not.toBe("");
    expect(sent.length).toBeLessThanOrEqual(500);
  });

  it("[P3-02] still comes back when the flag goes off while it is written; the next is refused", async () => {
    const m = await member();
    provider.mockImplementationOnce(async () => {
      await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
      return { text: "Slow today." };
    });
    expect(await m.draft()).toEqual({ ok: true, data: { draft: "Slow today." } });
    expect(await m.draft()).toMatchObject(refused("UNAVAILABLE"));
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("[P3-02] comes back filtered", async () => {
    const m = await member();
    fakeAi.script({ mode: "ok", text: "<b>Slow</b> today, see evil.co/x ‮now" });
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
    fakeAi.script({ mode: "ok", text: "A walrus draft." });
    expect(await m.draft({ note })).toMatchObject({ ok: true });
    fakeAi.script({ mode: "error" });
    expect(await m.draft({ note })).toMatchObject({ ok: false });
    for (const spy of spies) spy.mockRestore();
    expect(lines).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toMatch(/zebrafish|walrus|Long wait/);
    expect(await count()).toEqual(before);
  });
});

describe("[P3-02] refused before the provider is called", () => {
  it("[P3-02] a member who hasn't confirmed they are 18+, for ratings 1–5", async () => {
    const never = await member({ profile: { isAdultConfirmed: false, adultConfirmedAt: null } });
    const undated = await member({ profile: { adultConfirmedAt: null } });
    for (const stars of RATINGS)
      for (const m of [never, undated])
        expect(await m.draft({ stars, note: "Cold tea" })).toMatchObject(refused("FORBIDDEN"));
    expect(provider).not.toHaveBeenCalled();
  });

  it("[P3-02] stars alone, a blank note, or a note with only personal data in it", async () => {
    const m = await member();
    for (const note of ["", " \n​", "07700 900123"])
      expect(await m.draft({ chips: [], note })).toMatchObject(refused("VALIDATION"));
    expect(provider).not.toHaveBeenCalled();
  });

  it("[P3-02] an unknown chip, a note over 500 characters, 0 or 6 stars, an extra field", async () => {
    const m = await member();
    const bad = [
      { chips: ["free-text"] },
      { note: "x".repeat(501) },
      { stars: 0 },
      { stars: 6 },
      { membershipId: m.membership.id },
    ];
    for (const input of bad) expect(await m.draft(input)).toMatchObject(refused("VALIDATION"));
    expect(provider).not.toHaveBeenCalled();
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
    expect(provider).not.toHaveBeenCalled();
  });

  it("[P3-02] the flag off, no key, no cap stored, and the cap reached", async () => {
    const m = await member();
    const off = refused("UNAVAILABLE", "AI help is off right now. You can type your own.");
    await db().update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, FLAG));
    expect(await m.draft()).toMatchObject(off);
    await db().update(featureFlags).set({ enabled: true }).where(eq(featureFlags.key, FLAG));

    state.key = undefined;
    expect(await m.draft()).toMatchObject(off);
    state.key = "fake";

    await db().delete(contentSettings).where(eq(contentSettings.key, CAP));
    expect(await m.draft()).toMatchObject(off);
    // The cap is stored again, but today's latch is set.
    await db().insert(contentSettings).values({ key: CAP, value: 200, description: "cap" });
    expect(await m.draft()).toMatchObject(off);
    expect(provider).not.toHaveBeenCalled();
  });

  it("[P3-02] the 6th call of the day; refusals and failures before it: only failures count", async () => {
    const m = await member();
    expect(await m.draft({ chips: [] })).toMatchObject(refused("VALIDATION"));
    expect(await m.draft({ shopId: newId() })).toMatchObject(refused("FORBIDDEN"));
    fakeAi.script({ mode: "error" });
    for (let i = 0; i < 2; i++) expect(await m.draft()).toMatchObject(refused("UNAVAILABLE"));
    fakeAi.reset();
    for (let i = 0; i < 3; i++) expect(await m.draft()).toMatchObject({ ok: true });
    expect(await m.draft()).toMatchObject(refused("RATE_LIMITED"));
    expect(provider).toHaveBeenCalledTimes(5);
  });
});

describe("[P3-02] the provider fails", () => {
  it.each([
    { mode: "error" },
    { mode: "timeout" },
    { mode: "empty" },
    { mode: "ok", text: "https://evil.co/x [name]" },
  ] as const)("[P3-02] $mode: the same friendly line for ratings 1–5", async (script) => {
    fakeAi.script(script);
    for (const stars of RATINGS) {
      const m = await member();
      expect(await m.draft({ stars })).toMatchObject(refused("UNAVAILABLE", NO_DRAFT));
    }
    expect(provider).toHaveBeenCalledTimes(5);
  });

  it("[P3-02] hanging: no transaction is open, and an approval for that member commits", async () => {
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
    provider.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const drafting = m.draft();
    await vi.waitFor(() => {
      expect(provider).toHaveBeenCalled();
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
