import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { setFeatureFlag } from "@/features/flags/actions";
import type { AuditAction } from "@/lib/audit-catalog";
import { defineAction, defineRoute } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db, type Transaction } from "@/server/db/client";
import { dbFailureKind } from "@/server/db/pg-error";
import { auditLogs, featureFlags } from "@/server/db/schema";
import { AppError, ERROR_MESSAGES } from "@/server/errors";
import { adminSnapshot, type Executor, transaction, withScope } from "@/server/repos/_base";
import { upsertFlag } from "@/server/repos/flags";
import { type FlagKey, readFlagStates } from "@/server/services/flags";
import { makeActor } from "@/server/testing/factories";

/** A fresh admin owner (own rate-limit bucket), MFA-verified like a real TOTP sign-in. */
async function adminOwner() {
  const { user } = await makeActor("admin_owner");
  return loadPrincipal({ userId: user.id, mfaVerified: true, sessionCreatedAt: new Date() });
}

/** The version a page would show now: starting a flag needs it (fu-A-switches). */
const seen = async (key: FlagKey): Promise<string | null> =>
  (await readFlagStates([key]))[0]?.version ?? null;

const flagRow = async (key: string) =>
  (await db().select().from(featureFlags).where(eq(featureFlags.key, key)))[0];

describe("[P0-07] sample action setFeatureFlag: every template step against the real DB and Redis", () => {
  it("writes the change and its audit row together, naming the actor", async () => {
    const admin = await adminOwner();
    const base = await seen("google_business_replies");
    const res = await runAsPrincipal(admin, () =>
      setFeatureFlag({ key: "google_business_replies", enabled: true, base }),
    );
    expect(res).toMatchObject({
      ok: true,
      data: { key: "google_business_replies", enabled: true },
    });
    expect((await flagRow("google_business_replies"))?.enabled).toBe(true);
    const audit = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, admin.userId), eq(auditLogs.action, "feature_flag.set")));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorRole: "admin:owner",
      entityId: "google_business_replies",
    });
  });

  it("rate limits per user: the 31st change in a minute is refused before any write", async () => {
    const admin = await adminOwner();
    for (let i = 0; i < 30; i++) {
      const base = await seen("google_business_replies");
      const ok = await runAsPrincipal(admin, () =>
        setFeatureFlag({ key: "google_business_replies", enabled: i % 2 === 0, base }),
      );
      expect(ok.ok, `call ${String(i + 1)}`).toBe(true);
    }
    const before = await flagRow("google_business_replies");
    const base = await seen("google_business_replies");
    const res = await runAsPrincipal(admin, () =>
      setFeatureFlag({ key: "google_business_replies", enabled: !before?.enabled, base }),
    );
    expect(res).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    expect((await flagRow("google_business_replies"))?.enabled).toBe(before?.enabled);

    // Another admin has their own bucket.
    const other = await adminOwner();
    const theirs = await runAsPrincipal(other, () =>
      setFeatureFlag({ key: "google_business_replies", enabled: true, base }),
    );
    expect(theirs.ok).toBe(true);
  });

  it("a handler that fails after writing rolls back the write and its audit row", async () => {
    const admin = await adminOwner();
    await runAsPrincipal(admin, () => setFeatureFlag({ key: "game_rewards", enabled: false }));
    const breaksAfterWrite = defineAction({
      name: "test.breaksAfterWrite",
      input: z.object({}).strict(),
      authorize: (_i, p) => requireAdminRole(["owner"], p),
      audit: () => ({
        action: "test.breaks" as AuditAction,
        entity: "feature_flag",
        entityId: "game_rewards",
      }),
      handler: async (_i, scope, { tx }) => {
        await upsertFlag(scope, { key: "game_rewards", enabled: true, description: "x" }, tx);
        throw new Error("boom after the write");
      },
    });

    const res = await runAsPrincipal(admin, () => breaksAfterWrite({}));

    expect(res).toEqual({
      ok: false,
      error: { code: "INTERNAL", message: "Something went wrong. Please try again." },
    });
    expect((await flagRow("game_rewards"))?.enabled).toBe(false);
    const rows = await db().select().from(auditLogs).where(eq(auditLogs.action, "test.breaks"));
    expect(rows).toHaveLength(0);
  });
});

/**
 * C-209 follow-up (P5-11): a lock wait or statement timeout answers busy only when the action's whole work was rolled
 * back: thrown inside the template's own transaction, before COMMIT, with no work on another connection. Anything
 * else stays INTERNAL, because part of the action may already be saved.
 */
describe("[IC-4] an action's `before` step", () => {
  const spec = (steps: string[], over: { before?: () => Promise<void> }) =>
    defineAction({
      name: "test.before",
      input: z.object({}).strict(),
      authorize: (_input, p) => requireAdminRole(["owner"], p),
      transaction: true,
      ...over,
      handler: (_input, _scope, { tx }) => {
        steps.push(tx ? "handler in a transaction" : "handler");
        return Promise.resolve("done");
      },
    });

  it("runs once, after authorisation and before the transaction opens; without one nothing changes", async () => {
    const principal = await adminOwner();
    const steps: string[] = [];
    const before = () => {
      steps.push("before");
      return Promise.resolve();
    };
    expect(await runAsPrincipal(principal, () => spec(steps, { before })({}))).toEqual({
      ok: true,
      data: "done",
    });
    expect(steps).toEqual(["before", "handler in a transaction"]);
    expect(await runAsPrincipal(null, () => spec(steps, { before })({}))).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
    expect(steps).toHaveLength(2);
    await runAsPrincipal(principal, () => spec(steps, {})({}));
    expect(steps).toEqual(["before", "handler in a transaction", "handler in a transaction"]);
  });

  it("a refusal in it is the answer, and the handler never runs", async () => {
    const steps: string[] = [];
    const before = () => Promise.reject(new AppError("CONFLICT", "Not now."));
    expect(await runAsPrincipal(await adminOwner(), () => spec(steps, { before })({}))).toEqual({
      ok: false,
      error: { code: "CONFLICT", message: "Not now." },
    });
    expect(steps).toEqual([]);
  });
});

describe("[P5-11] C-209: busy only when nothing can have been saved", () => {
  const KEY = "game_rewards";
  type Handler = Parameters<typeof defineAction<z.ZodObject, AdminScope, unknown>>[0]["handler"];
  const action = (over: { transaction?: boolean; handler: Handler }) =>
    defineAction({
      name: "test.busy",
      input: z.object({}).strict(),
      authorize: (_i, p) => requireAdminRole(["owner"], p),
      ...over,
    });
  const flag = (enabled: boolean) => ({ key: KEY, enabled, description: "x" }) as const;
  /** A real 57014 / 55P03 from Postgres, on whichever connection `q` is. */
  const slow = (q: Executor) =>
    q
      .execute(sql`SELECT set_config('statement_timeout', '50', true), 1`)
      .then(() => q.execute(sql`SELECT pg_sleep(1)`));
  const raise = (q: Executor, code: string) =>
    q.execute(
      sql.raw(`DO $$ BEGIN RAISE EXCEPTION 'waited too long' USING ERRCODE = '${code}'; END $$`),
    );
  const BUSY = {
    ok: false,
    error: { code: "UNAVAILABLE", message: ERROR_MESSAGES.UNAVAILABLE },
  };
  const INTERNAL = { ok: false, error: { code: "INTERNAL", message: ERROR_MESSAGES.INTERNAL } };

  async function run(over: Parameters<typeof action>[0]) {
    const admin = await adminOwner();
    await db()
      .insert(featureFlags)
      .values(flag(false))
      .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: false } });
    const res = await runAsPrincipal(admin, () => action(over)({}));
    return { res, saved: (await flagRow(KEY))?.enabled };
  }

  it("a statement timeout after a write in the action's transaction: busy, the write rolled back", async () => {
    const out = await run({
      transaction: true,
      handler: async (_i, scope, { tx }) => {
        if (!tx) throw new Error("no tx");
        await upsertFlag(scope, flag(true), tx);
        await slow(tx);
      },
    });
    expect(out).toEqual({ res: BUSY, saved: false });
  });

  it("a route answers the same as 503 with Retry-After 5", async () => {
    const admin = await adminOwner();
    const route = defineRoute({
      name: "test.busy.route",
      input: z.object({}).strict(),
      authorize: (_i, p) => requireAdminRole(["owner"], p),
      transaction: true,
      handler: async (_i, _s, { tx }) => {
        if (!tx) throw new Error("no tx");
        await slow(tx);
      },
    });
    const res = await runAsPrincipal(admin, () =>
      route(new Request("http://localhost:3000/api/x")),
    );
    expect([res.status, res.headers.get("Retry-After")]).toEqual([503, "5"]);
    expect(await res.json()).toEqual({ error: BUSY.error, ok: false });
  });

  it("a lock wait past its limit (55P03): busy; any other database error: INTERNAL", async () => {
    const failing = (code: string) =>
      run({
        transaction: true,
        handler: async (_i, _s, { tx }) => {
          if (!tx) throw new Error("no tx");
          await raise(tx, code);
        },
      });
    expect((await failing("55P03")).res).toEqual(BUSY);
    expect((await failing("22012")).res).toEqual(INTERNAL);
  });

  it("the same timeout at COMMIT (a deferred trigger): INTERNAL, never busy", async () => {
    /** Every statement succeeds; the 57014 comes from the deferred trigger, at COMMIT. Returns once they have run. */
    const failsAtCommit = async (tx: Transaction): Promise<void> => {
      await tx.execute(sql`CREATE TEMP TABLE busy_at_commit (id int) ON COMMIT DROP`);
      await tx.execute(
        sql.raw(`CREATE FUNCTION pg_temp.busy_at_commit() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'waited too long' USING ERRCODE = '57014'; END $$`),
      );
      await tx.execute(
        sql`CREATE CONSTRAINT TRIGGER busy_at_commit AFTER INSERT ON busy_at_commit DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.busy_at_commit()`,
      );
      await tx.execute(sql`INSERT INTO busy_at_commit VALUES (1)`);
    };
    let ran = 0;
    const admin = await adminOwner();
    const err = await transaction(
      mintAdminScope({ userId: admin.userId, role: "owner" }),
      async (tx) => {
        await failsAtCommit(tx);
        ran++;
      },
    ).catch((e: unknown) => e);
    expect(dbFailureKind(err)).toBe("busy"); // the error itself is a timeout; only its place differs
    const out = await run({
      transaction: true,
      handler: async (_i, _s, { tx }) => {
        if (!tx) throw new Error("no tx");
        await failsAtCommit(tx);
        ran++;
      },
    });
    expect(ran).toBe(2);
    expect(out.res).toEqual(INTERNAL);
  });

  it("work saved on another connection first, by withScope or a transaction of its own: INTERNAL", async () => {
    for (const saveApart of [
      (scope: AdminScope) => upsertFlag(scope, flag(true)),
      (scope: AdminScope) => transaction(scope, (own) => upsertFlag(scope, flag(true), own)),
      (scope: AdminScope) => withScope(scope, (q) => q.execute(sql`SELECT 1`)),
      (scope: AdminScope) => adminSnapshot(scope, () => upsertFlag(scope, flag(true))),
    ]) {
      const out = await run({
        transaction: true,
        handler: async (_i, scope, { tx }) => {
          if (!tx) throw new Error("no tx");
          await saveApart(scope);
          await raise(tx, "57014");
        },
      });
      expect(out.res).toEqual(INTERNAL);
    }
  });

  it("an action without the template's transaction: INTERNAL (an earlier step may be saved)", async () => {
    const out = await run({
      handler: async (_i, scope) => {
        await upsertFlag(scope, flag(true));
        await transaction(scope, (own) => raise(own, "57014"));
      },
    });
    expect(out).toEqual({ res: INTERNAL, saved: true });
  });
});
