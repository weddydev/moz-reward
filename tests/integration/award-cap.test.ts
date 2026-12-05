import { and, eq, sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { type AwardCap, AWARD_CAP_DEFAULT } from "@/lib/award-cap";
import { newId } from "@/lib/id";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { auditLogs, contentSettings } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { withScope } from "@/server/repos/_base";
import { awardCapStepUp, readAwardCapCard, setAwardCap } from "@/server/services/award-cap";
import { makeUser } from "@/server/testing/factories";
import { makeAdmin } from "../fixtures/factories";

/**
 * C-97 (P2-15 plan §5, §7, §11; design check LOW 1): the admin owner edits the platform cap per award behind a step-up
 * bound to the new values; bounds are exactly award_cap()'s; each change is audited with the old and new values; a
 * moderator reads it but the database refuses their write; the trigger refuses any value award_cap() would ignore.
 */

const IP = "203.0.113.7";

async function admin(role: AdminRole): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

const SESSIONS = new WeakMap<AdminScope, string>();
const sid = (scope: AdminScope): string => {
  const id = SESSIONS.get(scope) ?? newId();
  SESSIONS.set(scope, id);
  return id;
};

const grant = (scope: AdminScope, cap: AwardCap, sessionId = sid(scope)) =>
  storeStepUpGrant({ sessionId, userId: scope.userId, ...awardCapStepUp(cap) });

const save = (scope: AdminScope, cap: AwardCap, sessionId: string | undefined = sid(scope)) =>
  setAwardCap(scope, { ...cap, sessionId, ip: IP });

async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, fields: err.fieldErrors };
    const e = pgError(err);
    return { code: e.code ?? "THROWN", constraint: e.constraint };
  }
  return null;
}

const stored = async (): Promise<unknown> =>
  (await db().select().from(contentSettings).where(eq(contentSettings.key, "award_cap")))[0]?.value;

const inForce = async (): Promise<AwardCap> => {
  const [row] = await db().execute<AwardCap>(sql`SELECT pence, gold FROM award_cap()`);
  return { pence: row?.pence ?? -1, gold: row?.gold ?? -1 };
};

const audits = (scope: AdminScope) =>
  db()
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.actorId, scope.userId), eq(auditLogs.action, "content.award_cap_update")),
    )
    .orderBy(auditLogs.at);

afterEach(async () => {
  // The cap is global: every test leaves the default in force for the other files on this worker.
  await db().delete(contentSettings).where(eq(contentSettings.key, "award_cap"));
});

describe("[P2-15] award cap (C-97): bounds, step-up, audit", () => {
  it("[P2-15] bounds ±1 at each edge: out of bounds is a field error and nothing is saved", async () => {
    const owner = await admin("owner");
    for (const [cap, field] of [
      [{ pence: 99, gold: 500 }, "pence"],
      [{ pence: 10_000_001, gold: 500 }, "pence"],
      [{ pence: 50_000, gold: 0 }, "gold"],
      [{ pence: 50_000, gold: 100_001 }, "gold"],
      [{ pence: 100.5, gold: 500 }, "pence"],
    ] as const) {
      await grant(owner, cap);
      const err = await errorOf(() => save(owner, cap));
      expect(err?.code, JSON.stringify(cap)).toBe("VALIDATION");
      expect(Object.keys(err?.fields ?? {}), JSON.stringify(cap)).toEqual([field]);
    }
    expect(await stored()).toBeUndefined();
    expect(await audits(owner)).toHaveLength(0);
    for (const cap of [
      { pence: 100, gold: 1 },
      { pence: 10_000_000, gold: 100_000 },
    ]) {
      await grant(owner, cap);
      await save(owner, cap);
      expect(await inForce()).toEqual(cap);
    }
  });

  it("[P2-15] each change writes one audit row with the old and new pence and gold (the default first)", async () => {
    const owner = await admin("owner");
    await grant(owner, { pence: 25_000, gold: 250 });
    expect(await save(owner, { pence: 25_000, gold: 250 })).toEqual({
      from: AWARD_CAP_DEFAULT,
      to: { pence: 25_000, gold: 250 },
    });
    await grant(owner, { pence: 30_000, gold: 300 });
    await save(owner, { pence: 30_000, gold: 300 });
    const rows = await audits(owner);
    expect(rows.map((r) => [r.entity, r.entityId, r.meta])).toEqual([
      [
        "content_setting",
        "award_cap",
        expect.objectContaining({ fromPence: 50_000, fromGold: 500, toPence: 25_000, toGold: 250 }),
      ],
      [
        "content_setting",
        "award_cap",
        expect.objectContaining({ fromPence: 25_000, fromGold: 250, toPence: 30_000, toGold: 300 }),
      ],
    ]);
    expect(rows.every((r) => r.ipHash !== null)).toBe(true);
  });

  it("[P2-15] L1: no step-up, one for other values, another session's or a used one → MFA_REQUIRED, nothing kept", async () => {
    const owner = await admin("owner");
    const cap = { pence: 20_000, gold: 200 };
    expect(await errorOf(() => save(owner, cap))).toMatchObject({ code: "MFA_REQUIRED" });
    await grant(owner, { pence: 20_000, gold: 201 });
    expect(await errorOf(() => save(owner, cap))).toMatchObject({ code: "MFA_REQUIRED" });
    await grant(owner, cap, newId());
    expect(await errorOf(() => save(owner, cap))).toMatchObject({ code: "MFA_REQUIRED" });
    expect(
      await errorOf(() => setAwardCap(owner, { ...cap, sessionId: undefined, ip: IP })),
    ).toMatchObject({ code: "REAUTH_REQUIRED" });
    expect(await stored()).toBeUndefined();
    expect(await audits(owner)).toHaveLength(0);
    await grant(owner, cap);
    await save(owner, cap);
    // The grant was used up: the same save again needs a new code.
    expect(await errorOf(() => save(owner, cap))).toMatchObject({ code: "MFA_REQUIRED" });
    expect(await audits(owner)).toHaveLength(1);
  });

  it("[P2-15] 10 changes an hour per owner, then RATE_LIMITED (fails closed)", async () => {
    const owner = await admin("owner");
    for (let i = 0; i < 10; i++) {
      expect(await errorOf(() => save(owner, { pence: 20_000, gold: 200 }))).toMatchObject({
        code: "MFA_REQUIRED",
      });
    }
    await grant(owner, { pence: 20_000, gold: 200 });
    expect(await errorOf(() => save(owner, { pence: 20_000, gold: 200 }))).toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(await stored()).toBeUndefined();
  });

  it("[P2-15] the card: owner edits, moderator reads (the default until one is stored), others are refused", async () => {
    const [owner, moderator, support, finance] = await Promise.all([
      admin("owner"),
      admin("moderator"),
      admin("support"),
      admin("finance"),
    ]);
    expect(await readAwardCapCard(owner)).toEqual({
      ...AWARD_CAP_DEFAULT,
      stored: false,
      editable: true,
    });
    expect(await readAwardCapCard(moderator)).toEqual({
      ...AWARD_CAP_DEFAULT,
      stored: false,
      editable: false,
    });
    await grant(owner, { pence: 12_345, gold: 123 });
    await save(owner, { pence: 12_345, gold: 123 });
    expect(await readAwardCapCard(moderator)).toEqual({
      pence: 12_345,
      gold: 123,
      stored: true,
      editable: false,
    });
    for (const scope of [support, finance]) {
      expect(await errorOf(() => readAwardCapCard(scope))).toMatchObject({ code: "FORBIDDEN" });
    }
    await grant(moderator, { pence: 20_000, gold: 200 });
    expect(await errorOf(() => save(moderator, { pence: 20_000, gold: 200 }))).toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("[P2-15] award cap (C-97): the database's walls", () => {
  it("[P2-15] a moderator's write is refused by RLS (0029) even past the service", async () => {
    const moderator = await admin("moderator");
    const as = (q: SQL) => withScope(moderator, (tx) => tx.execute(q));
    expect(
      await errorOf(() =>
        as(
          sql`INSERT INTO content_settings (key, value) VALUES ('award_cap', '{"pence": 20000, "gold": 200}')`,
        ),
      ),
    ).toMatchObject({ code: "42501" });
    await db()
      .insert(contentSettings)
      .values({ key: "award_cap", value: { pence: 30_000, gold: 300 } });
    const touched = await as(
      sql`UPDATE content_settings SET value = '{"pence": 20000, "gold": 200}' WHERE key = 'award_cap' RETURNING key`,
    );
    expect([...touched]).toHaveLength(0);
    expect(await inForce()).toEqual({ pence: 30_000, gold: 300 });
  });

  it("[P2-15] the trigger refuses every value award_cap() would ignore, for every role (the owner's direct write too)", async () => {
    const owner = await admin("owner");
    const bad: unknown[] = [
      {},
      [],
      5,
      "x",
      { pence: 99, gold: 1 },
      { pence: 10_000_001, gold: 1 },
      { pence: 100, gold: 0 },
      { pence: 100, gold: 100_001 },
      { pence: 100.5, gold: 1 },
      { pence: "100", gold: 1 },
      { pence: 100 },
      { gold: 1 },
      { pence: -100, gold: 1 },
      { pence: 1e12, gold: 1 },
    ];
    for (const value of bad) {
      const json = JSON.stringify(value);
      expect(
        await errorOf(() => db().insert(contentSettings).values({ key: "award_cap", value })),
        json,
      ).toEqual({ code: "23514", constraint: "content_settings_award_cap_valid" });
      expect(
        await errorOf(() =>
          withScope(owner, (tx) =>
            tx.execute(sql`INSERT INTO content_settings (key, value) VALUES ('award_cap', ${json}::jsonb)
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`),
          ),
        ),
        json,
      ).toMatchObject({ code: "23514" });
    }
    expect(await stored()).toBeUndefined();
    // Every value it accepts is one award_cap() uses as given (the two rules agree).
    for (const value of [
      { pence: 100, gold: 1 },
      { pence: 10_000_000, gold: 100_000 },
      { pence: 50_000, gold: 500, note: "kept" },
    ]) {
      await db()
        .insert(contentSettings)
        .values({ key: "award_cap", value })
        .onConflictDoUpdate({ target: contentSettings.key, set: { value } });
      expect(await inForce()).toEqual({ pence: value.pence, gold: value.gold });
    }
    // A valid row can't be moved into an invalid one, nor another key renamed into the cap.
    expect(
      await errorOf(() =>
        db()
          .update(contentSettings)
          .set({ value: { pence: 1 } })
          .where(eq(contentSettings.key, "award_cap")),
      ),
    ).toMatchObject({ code: "23514" });
    await db().insert(contentSettings).values({ key: "cap_probe", value: {} });
    expect(
      await errorOf(() =>
        db()
          .update(contentSettings)
          .set({ key: "award_cap" })
          .where(eq(contentSettings.key, "cap_probe")),
      ),
    ).toMatchObject({ code: "23514" });
    await db().delete(contentSettings).where(eq(contentSettings.key, "cap_probe"));
  });
});
