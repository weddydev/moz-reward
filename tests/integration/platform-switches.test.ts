import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_PAGES } from "@/content/legal";
import { setFeatureFlag } from "@/features/flags/actions";
import { FLAG_STALE_MESSAGE, type FlagState } from "@/lib/flag-switches";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, featureFlags } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { type FlagKey, isEnabled, setFlag } from "@/server/services/flags";
import { readPlatformSwitches } from "@/server/services/platform-switches";
import { readReviewHelpCard } from "@/server/services/review-help-daily";
import { makeActor } from "@/server/testing/factories";

/**
 * fu-A-switches (FOLLOWUPS DR-02, P4-10 step C): the switches on /admin/content against the real database. What the
 * card is told (stored, in effect, why), what turning one back on asks for, and what a stop never waits for.
 */
const KEYS: FlagKey[] = [
  "marketplace",
  "game_rewards",
  "game_paused",
  "broadcasts_paused",
  "ai_review_help",
];
const { "game-rules": rules, ...withoutRules } = LEGAL_PAGES;
if (!rules) throw new Error("the Game Rules page is part of the registry (P5-05)");
const signedOff = { ...LEGAL_PAGES, "game-rules": { ...rules, draft: false } };

const clear = () => db().delete(featureFlags).where(inArray(featureFlags.key, KEYS));
beforeEach(async () => {
  for (const key of KEYS) vi.stubEnv(`FLAG_${key.toUpperCase()}`, "");
  await clear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await clear();
});

async function owner() {
  const { user } = await makeActor("admin_owner");
  return {
    userId: user.id,
    scope: mintAdminScope({ userId: user.id, role: "owner" }),
    principal: await loadPrincipal({
      userId: user.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    }),
  };
}
const storedOf = async (key: FlagKey): Promise<boolean | undefined> =>
  (await db().select().from(featureFlags).where(eq(featureFlags.key, key)))[0]?.enabled;
async function stateOf(scope: AdminScope, key: FlagKey): Promise<FlagState> {
  const found = (await readPlatformSwitches(scope)).flags.find((f) => f.key === key);
  if (!found) throw new Error(`no ${key}`);
  return found;
}
async function refusal(run: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await run;
    return null;
  } catch (e) {
    if (isAppError(e)) return { code: e.code, message: e.message };
    throw e;
  }
}

describe("[P5-14] game rewards wait for the Game Rules page (C-308)", () => {
  it("[P5-14] production, page missing or a draft: on is refused and nothing is stored; off is always taken", async () => {
    const { scope } = await owner();
    vi.stubEnv("APP_ENV", "production");
    for (const [pages, words] of [
      [withoutRules, "Missing: /legal/game-rules"],
      [LEGAL_PAGES, "Still a draft (H-74): /legal/game-rules"],
    ] as const) {
      const refused = await refusal(
        setFlag(scope, { key: "game_rewards", enabled: true }, undefined, pages),
      );
      expect(refused?.code).toBe("CONFLICT");
      expect(refused?.message).toContain(words);
      expect(await storedOf("game_rewards")).toBeUndefined();
      await setFlag(scope, { key: "game_rewards", enabled: false }, undefined, pages);
      expect(await storedOf("game_rewards")).toBe(false);
      await clear();
    }
    await setFlag(scope, { key: "game_rewards", enabled: true }, undefined, signedOff);
    expect(await isEnabled("game_rewards", signedOff)).toBe(true);
  });

  it("[P5-14] production with a draft: a row or an env value left on still reads as off", async () => {
    const { scope } = await owner();
    await setFlag(scope, { key: "game_rewards", enabled: true });
    vi.stubEnv("APP_ENV", "production");
    expect(await isEnabled("game_rewards")).toBe(false);
    expect(await stateOf(scope, "game_rewards")).toMatchObject({
      stored: true,
      on: false,
      problem: expect.stringContaining("Still a draft") as string,
    });
    vi.stubEnv("FLAG_GAME_REWARDS", "true");
    expect(await isEnabled("game_rewards")).toBe(false);
    vi.stubEnv("APP_ENV", "staging");
    expect(await isEnabled("game_rewards")).toBe(true);
  });
});

describe("[P5-14] what the card is told", () => {
  it("[P5-14] the stored value, the one in effect, and the environment's when it wins", async () => {
    const { scope } = await owner();
    expect(await stateOf(scope, "marketplace")).toEqual({
      key: "marketplace",
      stored: null,
      env: null,
      problem: null,
      on: false,
      version: null,
    });
    await setFlag(scope, { key: "marketplace", enabled: true });
    expect(await stateOf(scope, "marketplace")).toMatchObject({ stored: true, on: true });
    vi.stubEnv("FLAG_MARKETPLACE", "false");
    expect(await stateOf(scope, "marketplace")).toMatchObject({
      stored: true,
      env: false,
      on: false,
    });
    vi.stubEnv("FLAG_GAME_PAUSED", "true");
    expect(await stateOf(scope, "game_paused")).toMatchObject({
      stored: null,
      env: true,
      on: true,
    });
  });

  it("[P5-14] FLAG_GAME_REWARDS=true over a stored off pays nothing, so it is never shown as on", async () => {
    const { scope } = await owner();
    vi.stubEnv("FLAG_GAME_REWARDS", "true");
    expect(await stateOf(scope, "game_rewards")).toMatchObject({
      stored: null,
      env: true,
      on: false,
    });
    await setFlag(scope, { key: "game_rewards", enabled: false });
    expect(await stateOf(scope, "game_rewards")).toMatchObject({ stored: false, on: false });
    await setFlag(scope, { key: "game_rewards", enabled: true });
    expect(await stateOf(scope, "game_rewards")).toMatchObject({ stored: true, on: true });
  });

  it("[P5-14] review help says off, and why, under FLAG_AI_REVIEW_HELP=false", async () => {
    const { scope } = await owner();
    await setFlag(scope, { key: "ai_review_help", enabled: true });
    expect((await readReviewHelpCard(scope)).flag).toMatchObject({
      stored: true,
      on: true,
      env: null,
    });
    vi.stubEnv("FLAG_AI_REVIEW_HELP", "false");
    expect((await readReviewHelpCard(scope)).flag).toMatchObject({
      stored: true,
      on: false,
      env: false,
    });
  });

  it("[P5-14] a moderator reads it and may not change it; support and finance don't read it", async () => {
    const { user } = await makeActor("admin_moderator");
    const read = await readPlatformSwitches(mintAdminScope({ userId: user.id, role: "moderator" }));
    expect(read.editable).toBe(false);
    expect(read.flags.map((f) => f.key)).toEqual([
      "marketplace",
      "game_rewards",
      "game_paused",
      "broadcasts_paused",
    ]);
    for (const role of ["support", "finance"] as const)
      expect(
        await refusal(readPlatformSwitches(mintAdminScope({ userId: user.id, role }))),
      ).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("[P5-14] two owners, one switch", () => {
  const set = (who: Awaited<ReturnType<typeof owner>>, input: Record<string, unknown>) =>
    runAsPrincipal(who.principal, () => setFeatureFlag(input));
  const stale = { ok: false, error: { code: "CONFLICT", message: FLAG_STALE_MESSAGE } };

  it("[P5-14] turning on from an old page is refused, a stop never is; the audit rows hold from and to", async () => {
    const [a, b] = [await owner(), await owner()];
    const first = await set(a, { key: "marketplace", enabled: true, base: null });
    expect(first).toMatchObject({ ok: true, data: { from: null, enabled: true } });
    const seen = (await stateOf(a.scope, "marketplace")).version;
    expect(seen).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    // B stops it; A's page is now old.
    expect(await set(b, { key: "marketplace", enabled: false, base: seen })).toMatchObject({
      ok: true,
      data: { from: true, enabled: false },
    });
    expect(await set(a, { key: "marketplace", enabled: true, base: seen })).toMatchObject(stale);
    expect(await set(a, { key: "marketplace", enabled: true, base: null })).toMatchObject(stale);
    expect(await storedOf("marketplace")).toBe(false);
    const fresh = (await stateOf(a.scope, "marketplace")).version;
    expect(await set(a, { key: "marketplace", enabled: true, base: fresh })).toMatchObject({
      ok: true,
    });
    // B's stop from a page two changes old goes through.
    expect(await set(b, { key: "marketplace", enabled: false, base: seen })).toMatchObject({
      ok: true,
    });
    expect(await storedOf("marketplace")).toBe(false);
    const rows = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(
          inArray(auditLogs.actorId, [a.userId, b.userId]),
          eq(auditLogs.action, "feature_flag.set"),
        ),
      )
      .orderBy(auditLogs.at);
    expect(rows.map((r) => r.meta)).toEqual([
      expect.objectContaining({ from: null, to: true }),
      expect.objectContaining({ from: true, to: false }),
      expect.objectContaining({ from: false, to: true }),
      expect.objectContaining({ from: true, to: false }),
    ]);
  });

  it("[P5-14] for a pause the stop is 'on': pausing from an old page works, un-pausing from one is refused", async () => {
    const [a, b] = [await owner(), await owner()];
    for (const key of ["game_paused", "broadcasts_paused"] as const) {
      expect(await set(a, { key, enabled: false, base: null })).toMatchObject({ ok: true });
      expect(await set(b, { key, enabled: true, base: null })).toMatchObject({ ok: true });
      expect(await set(a, { key, enabled: false, base: null })).toMatchObject(stale);
      expect(await storedOf(key)).toBe(true);
    }
  });

  it("[P5-14] starting something without saying which version was seen is refused; a stop needs none", async () => {
    const a = await owner();
    for (const [key, start] of [
      ["marketplace", true],
      ["game_paused", false],
    ] as const) {
      expect(await set(a, { key, enabled: start })).toMatchObject({
        ok: false,
        error: { code: "VALIDATION" },
      });
      expect(await storedOf(key)).toBeUndefined();
      expect(await set(a, { key, enabled: !start })).toMatchObject({ ok: true });
    }
  });

  it("[P5-14] the first row written by two owners at once: the second start is refused, not laid over the stop", async () => {
    const [a, b] = [await owner(), await owner()];
    let late: Promise<unknown> = Promise.resolve();
    await transaction(a.scope, async (tx) => {
      await setFlag(a.scope, { key: "marketplace", enabled: false, base: null }, tx);
      // B sees no row yet (A hasn't committed) and waits on A's insert.
      late = set(b, { key: "marketplace", enabled: true, base: null });
      await vi.waitFor(
        async () => {
          const [row] = await db().execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'
                   AND query ILIKE 'insert into "feature_flags"%'`,
          );
          expect(row?.n).toBe(1);
        },
        { timeout: 5_000, interval: 25 },
      );
    });
    expect(await late).toMatchObject(stale);
    expect(await storedOf("marketplace")).toBe(false);
  });
});
