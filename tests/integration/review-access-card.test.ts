import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFeatureFlag } from "@/features/flags/actions";
import { FLAG_STALE_MESSAGE } from "@/lib/flag-switches";
import { REVIEW_ACCESS_MAX_MS, reviewAccessOpen } from "@/server/auth/review-access";
import { REVIEW_EMAIL } from "@/server/auth/review-account";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, featureFlags } from "@/server/db/schema";
import type * as AlertModule from "@/server/security/alert";
import { securityAlert } from "@/server/security/alert";
import { readReviewAccessCard } from "@/server/services/review-access-card";
import { makeActor, makeUser } from "@/server/testing/factories";

vi.mock("@/server/security/alert", async (importOriginal) => ({
  ...(await importOriginal<typeof AlertModule>()),
  securityAlert: vi.fn(),
}));

/**
 * W7 (C-327) part 3c: the "Google Play reviewers" card and its switch against the real database. What the card is
 * told for each state, who may turn it on or renew it, and what a renewal does. The sign-in itself:
 * review-sign-in.test.ts.
 */
const CODE = randomBytes(16).toString("hex");
const HASH = createHash("sha256").update(CODE).digest("hex");
const DAY = 24 * 60 * 60 * 1000;
const KEY = eq(featureFlags.key, "review_access");

type AdminRole = "admin_owner" | "admin_moderator" | "admin_support" | "admin_finance";
async function admin(role: AdminRole) {
  const { user } = await makeActor(role);
  const principal = await loadPrincipal({
    userId: user.id,
    mfaVerified: true,
    sessionCreatedAt: new Date(),
  });
  return {
    userId: user.id,
    set: (enabled: boolean, base?: string | null) =>
      runAsPrincipal(principal, () => setFeatureFlag({ key: "review_access", enabled, base })),
  };
}
const row = async () => (await db().select().from(featureFlags).where(KEY))[0];
/** Inserted afresh: an update's updated_at is always the database's own now(). */
async function store(
  enabled: boolean,
  ageMs = 0,
  updatedBy: string | null = setter,
): Promise<Date> {
  const updatedAt = new Date(Date.now() - ageMs);
  await db().delete(featureFlags).where(KEY);
  await db().insert(featureFlags).values({ key: "review_access", enabled, updatedAt, updatedBy });
  return updatedAt;
}
const alerts = () => vi.mocked(securityAlert).mock.calls;
const audits = async (actorId: string) =>
  (
    await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, actorId), eq(auditLogs.action, "feature_flag.set")))
      .orderBy(auditLogs.at)
  ).map((r) => r.meta);

let setter = "";
let scope: AdminScope;
const card = (now?: number) => readReviewAccessCard(scope, now);

beforeEach(async () => {
  vi.stubEnv("REVIEW_CODE_SHA256", HASH);
  vi.stubEnv("FLAG_REVIEW_ACCESS", "");
  setter = (await makeUser()).id;
  scope = mintAdminScope({ userId: setter, role: "owner" });
  await db().delete(featureFlags).where(KEY);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await db().delete(featureFlags).where(KEY);
});

describe("[P5-13] W7: what the Google Play reviewers card is told", () => {
  it("[P5-13] off, with or without a row", async () => {
    const off = { state: "off", until: null, reason: null, editable: true };
    expect(await card()).toEqual({ ...off, version: null });
    await store(false);
    expect(await card()).toEqual({ ...off, version: expect.stringMatching(/Z$/) as string });
  });

  it("[P5-13] open until 14 days after it was set, closed from that very moment, as the sign-in itself", async () => {
    const until = (await store(true)).getTime() + REVIEW_ACCESS_MAX_MS;
    for (const now of [undefined, until - 1]) {
      expect(await card(now)).toMatchObject({
        state: "open",
        until: new Date(until).toISOString(),
        reason: null,
      });
      expect(await reviewAccessOpen(now)).toBe(true);
    }
    for (const now of [until, until + DAY]) {
      expect(await card(now)).toMatchObject({ state: "closed", until: null, reason: "expired" });
      expect(await reviewAccessOpen(now)).toBe(false);
    }
  });

  it("[P5-13] on, but closed: no valid code, the server's settings, or an admin whose account is gone", async () => {
    await store(true);
    for (const bad of ["", "not-a-hash", createHash("sha256").update("").digest("hex")]) {
      vi.stubEnv("REVIEW_CODE_SHA256", bad);
      expect(await card()).toMatchObject({ state: "closed", until: null, reason: "no_code" });
      expect(await reviewAccessOpen()).toBe(false);
    }
    vi.stubEnv("FLAG_REVIEW_ACCESS", "false");
    expect(await card()).toMatchObject({ state: "closed", reason: "forced_off" });
    vi.stubEnv("REVIEW_CODE_SHA256", HASH);
    expect(await card()).toMatchObject({ state: "closed", reason: "forced_off" });
    // The environment can never force it on.
    vi.stubEnv("FLAG_REVIEW_ACCESS", "true");
    expect(await card()).toMatchObject({ state: "open" });
    await store(false);
    expect(await card()).toMatchObject({ state: "off", reason: null });
    await store(true, 0, null);
    expect(await card()).toMatchObject({ state: "closed", reason: "no_admin" });
    expect(await reviewAccessOpen()).toBe(false);
  });

  it("[P5-13] off on a server that can't let anyone in: the reason is there before anyone tries", async () => {
    vi.stubEnv("REVIEW_CODE_SHA256", "");
    expect(await card()).toMatchObject({ state: "off", reason: "no_code" });
    vi.stubEnv("FLAG_REVIEW_ACCESS", "off");
    expect(await card()).toMatchObject({ state: "off", reason: "forced_off" });
  });

  it("[P5-13] never the code, its hash or the review email; a moderator reads it without the buttons", async () => {
    await store(true);
    const text = JSON.stringify(await card());
    for (const secret of [CODE, HASH, REVIEW_EMAIL]) expect(text).not.toContain(secret);
    const read = await readReviewAccessCard(mintAdminScope({ userId: setter, role: "moderator" }));
    expect(read).toMatchObject({ state: "open", editable: false });
    for (const role of ["support", "finance"] as const)
      await expect(
        readReviewAccessCard(mintAdminScope({ userId: setter, role })),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("[P5-13] W7: turning it on, off and renewing", () => {
  it("[P5-13] an owner turns it on, renews it and turns it off: one audit row each, one alert per opening", async () => {
    const owner = await admin("admin_owner");
    expect(await owner.set(true, null)).toMatchObject({ ok: true, data: { from: null } });
    expect(alerts()).toEqual([["auth.review_access_on", { adminId: owner.userId }]]);

    const first = await card();
    expect(await owner.set(true, first.version)).toMatchObject({ ok: true, data: { from: true } });
    expect(alerts()).toHaveLength(2);
    // The same press sent again comes from an old page now: nothing is stored, told or renewed twice.
    expect(await owner.set(true, first.version)).toMatchObject({
      ok: false,
      error: { code: "CONFLICT", message: FLAG_STALE_MESSAGE },
    });
    expect(alerts()).toHaveLength(2);

    expect(await owner.set(false)).toMatchObject({ ok: true });
    expect(await card()).toMatchObject({ state: "off" });
    expect(alerts()).toHaveLength(2);
    expect(await audits(owner.userId)).toEqual([
      expect.objectContaining({ from: null, to: true }),
      expect.objectContaining({ from: true, to: true }),
      expect.objectContaining({ from: true, to: false }),
    ]);
  });

  it.each([
    ["still open", 10 * DAY, "open"],
    ["expired", 20 * DAY, "closed"],
  ] as const)("[P5-13] renewing while %s moves the 14 days on from now", async (_, age, state) => {
    await store(true, age);
    const before = await card();
    expect(before.state).toBe(state);
    const owner = await admin("admin_owner");
    const from = Date.now();
    expect(await owner.set(true, before.version)).toMatchObject({ ok: true });
    const after = await card();
    expect(after.state).toBe("open");
    // The database's clock, so a little slack against this one.
    const until = Date.parse(after.until ?? "");
    expect(Math.abs(until - (from + REVIEW_ACCESS_MAX_MS))).toBeLessThan(60_000);
    expect(alerts()).toEqual([["auth.review_access_on", { adminId: owner.userId }]]);
  });

  it("[P5-13] every other admin is refused by the server, on, renewed or off: nothing changes, nobody is alerted", async () => {
    for (const role of ["admin_moderator", "admin_support", "admin_finance"] as const) {
      const other = await admin(role);
      const forbidden = { ok: false, error: { code: "FORBIDDEN" } };
      await db().delete(featureFlags).where(KEY);
      expect(await other.set(true, null)).toMatchObject(forbidden);
      expect(await row()).toBeUndefined();
      const at = await store(true, DAY);
      expect(await other.set(true, (await card()).version)).toMatchObject(forbidden);
      expect(await other.set(false)).toMatchObject(forbidden);
      expect(await row()).toMatchObject({ enabled: true, updatedAt: at, updatedBy: setter });
    }
    expect(alerts()).toEqual([]);
  });

  it("[P5-13] a server that can't let anyone in refuses on and renew with the reason; off always works", async () => {
    const owner = await admin("admin_owner");
    vi.stubEnv("REVIEW_CODE_SHA256", "");
    const noCode = {
      ok: false,
      error: {
        code: "CONFLICT",
        message: "It can't be turned on. This server has no valid review code yet.",
      },
    };
    expect(await owner.set(true, null)).toMatchObject(noCode);
    expect(await row()).toBeUndefined();
    const at = await store(true, DAY);
    expect(await owner.set(true, (await card()).version)).toMatchObject(noCode);
    expect(await row()).toMatchObject({ enabled: true, updatedAt: at });
    vi.stubEnv("FLAG_REVIEW_ACCESS", "false");
    expect(await owner.set(true, (await card()).version)).toMatchObject({
      ok: false,
      error: { message: "It can't be turned on. This server's settings force it off." },
    });
    expect(alerts()).toEqual([]);
    expect(await audits(owner.userId)).toEqual([]);
    expect(await owner.set(false)).toMatchObject({ ok: true });
    expect(await row()).toMatchObject({ enabled: false });
  });
});
