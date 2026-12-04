import { and, eq, sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setAiDailyCapAction } from "@/features/admin/ai-help/actions";
import { setFeatureFlag } from "@/features/flags/actions";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, contentSettings, featureFlags } from "@/server/db/schema";
import type * as EnvModule from "@/server/env";
import { withScope } from "@/server/repos/_base";
import { aiDailyCapPence } from "@/server/services/ai-cap";
import { isEnabled } from "@/server/services/flags";
import { makeActor, makeUser } from "@/server/testing/factories";
import { makeAdmin } from "../fixtures/factories";

/** P3-02 step B: who may switch AI review help on and how much it may spend (plan §4). No provider is called. */
const state = vi.hoisted(() => ({ key: undefined as string | undefined }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return { ...actual, env: () => ({ ...actual.env(), AI_API_KEY: state.key }) };
});

const CAP = "ai_daily_cap_pence";
const FLAG = "ai_review_help";

async function owner() {
  const { user } = await makeActor("admin_owner");
  return loadPrincipal({ userId: user.id, mfaVerified: true, sessionCreatedAt: new Date() });
}
const storedCap = async (): Promise<unknown> =>
  (await db().select().from(contentSettings).where(eq(contentSettings.key, CAP)))[0]?.value;
const flagOn = async () =>
  (await db().select().from(featureFlags).where(eq(featureFlags.key, FLAG)))[0]?.enabled ?? false;
const toggle = async (enabled: boolean) => {
  const admin = await owner();
  return runAsPrincipal(admin, () => setFeatureFlag({ key: FLAG, enabled }));
};

beforeEach(async () => {
  state.key = "fake";
  vi.unstubAllEnvs();
  await db().delete(featureFlags).where(eq(featureFlags.key, FLAG));
  await db().delete(contentSettings).where(eq(contentSettings.key, CAP));
});

describe("[P3-02] the ai_review_help flag", () => {
  it("[P3-02] can't be switched on without a key, can always be switched off, and is off without one", async () => {
    expect((await toggle(true)).ok).toBe(true);
    expect(await isEnabled(FLAG)).toBe(true);
    state.key = undefined;
    expect(await isEnabled(FLAG)).toBe(false);
    expect((await toggle(false)).ok).toBe(true);
    expect(await toggle(true)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(await flagOn()).toBe(false);
  });

  it("[P3-02] the environment can force it off, never on", async () => {
    vi.stubEnv("FLAG_AI_REVIEW_HELP", "true");
    expect(await isEnabled(FLAG)).toBe(false);
    await toggle(true);
    vi.stubEnv("FLAG_AI_REVIEW_HELP", "false");
    expect(await isEnabled(FLAG)).toBe(false);
  });

  it("[P3-02] switching it on stores the £2 cap only when none is stored", async () => {
    expect(await aiDailyCapPence()).toBe(0);
    await toggle(true);
    expect(await storedCap()).toBe(200);
    await db().update(contentSettings).set({ value: 0 }).where(eq(contentSettings.key, CAP));
    await toggle(false);
    await toggle(true);
    expect(await storedCap()).toBe(0);
  });
});

describe("[P3-02] the daily cap", () => {
  it("[P3-02] the admin owner sets whole pence from 0 to 2000; each change is audited with the old value", async () => {
    const admin = await owner();
    const set = (pence: number) => runAsPrincipal(admin, () => setAiDailyCapAction({ pence }));
    for (const bad of [2001, -1, 1.5])
      expect(await set(bad)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await storedCap()).toBeUndefined();
    expect(await set(2000)).toMatchObject({ ok: true });
    expect(await set(0)).toMatchObject({ ok: true });
    expect(await aiDailyCapPence()).toBe(0);
    const rows = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, admin.userId), eq(auditLogs.action, "ai_help.cap_set")))
      .orderBy(auditLogs.at);
    expect(rows.map((r) => r.meta)).toEqual([
      expect.objectContaining({ from: null, to: 2000 }),
      expect.objectContaining({ from: 2000, to: 0 }),
    ]);
  });

  it("[P3-02] an invalid stored value counts as 0", async () => {
    for (const value of [5000, -1, "lots", { pence: 200 }]) {
      await db()
        .insert(contentSettings)
        .values({ key: CAP, value })
        .onConflictDoUpdate({ target: contentSettings.key, set: { value } });
      expect(await aiDailyCapPence()).toBe(0);
    }
  });

  it("[P3-02] the database lets only the admin owner write it; a moderator keeps the other keys", async () => {
    const [ownerUser, modUser] = await Promise.all([makeUser(), makeUser()]);
    await Promise.all([makeAdmin(ownerUser.id, "owner"), makeAdmin(modUser.id, "moderator")]);
    const as = (userId: string, role: "owner" | "moderator", q: SQL) =>
      withScope(mintAdminScope({ userId, role }), (tx) => tx.execute(q));
    const insert = sql`INSERT INTO content_settings (key, value) VALUES (${CAP}, '100')`;
    await expect(as(modUser.id, "moderator", insert)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await as(ownerUser.id, "owner", insert);
    for (const q of [
      sql`UPDATE content_settings SET value = '2000' WHERE key = ${CAP} RETURNING key`,
      sql`DELETE FROM content_settings WHERE key = ${CAP} RETURNING key`,
    ])
      expect([...(await as(modUser.id, "moderator", q))]).toHaveLength(0);
    expect(await storedCap()).toBe(100);
    // A moderator can't rename another key into the cap either.
    const other = sql`INSERT INTO content_settings (key, value) VALUES ('ai_probe', '2000')`;
    await as(modUser.id, "moderator", other);
    await db().delete(contentSettings).where(eq(contentSettings.key, CAP));
    await expect(
      as(
        modUser.id,
        "moderator",
        sql`UPDATE content_settings SET key = ${CAP} WHERE key = 'ai_probe'`,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await db().delete(contentSettings).where(eq(contentSettings.key, "ai_probe"));
  });
});
