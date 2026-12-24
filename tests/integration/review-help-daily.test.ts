import { and, eq, sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setReviewHelpDailyAction } from "@/features/admin/content/review-help-actions";
import { setFeatureFlag } from "@/features/flags/actions";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { auditLogs, contentSettings, featureFlags } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import { isEnabled, readFlagStates } from "@/server/services/flags";
import { readReviewHelpCard, reviewHelpDailyPerUser } from "@/server/services/review-help-daily";
import { makeActor, makeUser } from "@/server/testing/factories";
import { makeAdmin } from "../fixtures/factories";

/** P3-02b (C-205; design check HIGH-1, MEDIUM-2): who may switch review help on and how many drafts a customer gets. */
const KEY = "review_help_daily_per_user";
const FLAG = "ai_review_help";

async function principal(role: "admin_owner" | "admin_moderator" = "admin_owner") {
  const { user } = await makeActor(role);
  return loadPrincipal({ userId: user.id, mfaVerified: true, sessionCreatedAt: new Date() });
}
const stored = async (): Promise<unknown> =>
  (await db().select().from(contentSettings).where(eq(contentSettings.key, KEY)))[0]?.value;
const toggle = async (enabled: boolean) => {
  const admin = await principal();
  const base = (await readFlagStates([FLAG]))[0]?.version ?? null;
  return runAsPrincipal(admin, () => setFeatureFlag({ key: FLAG, enabled, base }));
};

beforeEach(async () => {
  vi.unstubAllEnvs();
  await db().delete(featureFlags).where(eq(featureFlags.key, FLAG));
  await db().delete(contentSettings).where(eq(contentSettings.key, KEY));
});

describe("[P3-02b] the review help flag", () => {
  it("[P3-02b] the admin owner switches it on and off without any key; nothing else is stored", async () => {
    expect(await isEnabled(FLAG)).toBe(false);
    expect((await toggle(true)).ok).toBe(true);
    expect(await isEnabled(FLAG)).toBe(true);
    expect(await stored()).toBeUndefined();
    expect((await toggle(false)).ok).toBe(true);
    expect(await isEnabled(FLAG)).toBe(false);
  });

  it("[P3-02b] the environment can force it off, never on", async () => {
    vi.stubEnv("FLAG_AI_REVIEW_HELP", "true");
    expect(await isEnabled(FLAG)).toBe(false);
    await toggle(true);
    expect(await isEnabled(FLAG)).toBe(true);
    vi.stubEnv("FLAG_AI_REVIEW_HELP", "false");
    expect(await isEnabled(FLAG)).toBe(false);
  });
});

describe("[P3-02b] drafts per customer per day", () => {
  it("[P3-02b] 5 when none is stored; the admin owner sets 1 to 20, each change audited from/to", async () => {
    expect(await reviewHelpDailyPerUser()).toBe(5);
    const admin = await principal();
    const set = (perUser: number) =>
      runAsPrincipal(admin, () => setReviewHelpDailyAction({ perUser }));
    for (const bad of [0, 21, -1, 1.5])
      expect(await set(bad)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await stored()).toBeUndefined();
    expect(await set(20)).toMatchObject({ ok: true, data: { from: null, to: 20 } });
    expect(await set(1)).toMatchObject({ ok: true, data: { from: 20, to: 1 } });
    expect(await reviewHelpDailyPerUser()).toBe(1);
    const rows = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorId, admin.userId),
          eq(auditLogs.action, "content.review_help_daily_update"),
        ),
      )
      .orderBy(auditLogs.at);
    expect(rows.map((r) => r.meta)).toEqual([
      expect.objectContaining({ from: null, to: 20 }),
      expect.objectContaining({ from: 20, to: 1 }),
    ]);
  });

  it("[P3-02b] the database refuses anything but a whole number 1 to 20, even from its owner", async () => {
    for (const value of [0, 21, -1, 2.5, "5", { perUser: 5 }, null, true]) {
      const err: unknown = await db()
        .insert(contentSettings)
        .values({ key: KEY, value })
        .onConflictDoUpdate({ target: contentSettings.key, set: { value } })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(pgError(err), JSON.stringify(value)).toEqual({
        code: "23514",
        constraint: "content_settings_review_help_daily_valid",
      });
    }
    await db().insert(contentSettings).values({ key: KEY, value: 12 });
    expect(await reviewHelpDailyPerUser()).toBe(12);
    // Renaming another key into it is checked too.
    await db().insert(contentSettings).values({ key: "rh_probe", value: 50 });
    await db().delete(contentSettings).where(eq(contentSettings.key, KEY));
    await expect(
      db().execute(sql`UPDATE content_settings SET key = ${KEY} WHERE key = 'rh_probe'`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    await db().delete(contentSettings).where(eq(contentSettings.key, "rh_probe"));
  });

  it("[P3-02b] the database lets only the admin owner write it; a moderator keeps the other keys", async () => {
    const [ownerUser, modUser] = await Promise.all([makeUser(), makeUser()]);
    await Promise.all([makeAdmin(ownerUser.id, "owner"), makeAdmin(modUser.id, "moderator")]);
    const as = (userId: string, role: "owner" | "moderator", q: SQL) =>
      withScope(mintAdminScope({ userId, role }), (tx) => tx.execute(q));
    const insert = sql`INSERT INTO content_settings (key, value) VALUES (${KEY}, '3')`;
    await expect(as(modUser.id, "moderator", insert)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await as(ownerUser.id, "owner", insert);
    for (const q of [
      sql`UPDATE content_settings SET value = '9' WHERE key = ${KEY} RETURNING key`,
      sql`DELETE FROM content_settings WHERE key = ${KEY} RETURNING key`,
    ])
      expect([...(await as(modUser.id, "moderator", q))]).toHaveLength(0);
    expect(await stored()).toBe(3);
    const other = sql`INSERT INTO content_settings (key, value) VALUES ('rh_probe', '3')`;
    await as(modUser.id, "moderator", other);
    await db().delete(contentSettings).where(eq(contentSettings.key, KEY));
    await expect(
      as(
        modUser.id,
        "moderator",
        sql`UPDATE content_settings SET key = ${KEY} WHERE key = 'rh_probe'`,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await db().delete(contentSettings).where(eq(contentSettings.key, "rh_probe"));
  });

  it("[P3-02b] the card: owner may edit, moderator reads, every other admin role is refused", async () => {
    await db().insert(contentSettings).values({ key: KEY, value: 8 });
    await toggle(true);
    const card = async (role: "owner" | "moderator" | "support" | "finance") => {
      const user = await makeUser();
      await makeAdmin(user.id, role);
      return readReviewHelpCard(mintAdminScope({ userId: user.id, role }));
    };
    const flag = {
      key: FLAG,
      stored: true,
      env: null,
      problem: null,
      on: true,
      version: expect.any(String) as string,
    };
    expect(await card("owner")).toEqual({
      flag,
      perUser: 8,
      stored: true,
      editable: true,
    });
    expect(await card("moderator")).toEqual({
      flag,
      perUser: 8,
      stored: true,
      editable: false,
    });
    for (const role of ["support", "finance"] as const)
      await expect(card(role)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
