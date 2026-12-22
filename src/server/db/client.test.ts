import { beforeAll, describe, expect, it, vi } from "vitest";

describe("[P0-20] one pool per database role, per process", () => {
  // The first import loads the driver, schema and env (cold, over 5 s on a busy laptop during the full
  // unit run): do it once in setup, so each test's timeout covers only its own checks.
  beforeAll(async () => {
    await import("./client");
  }, 60_000);

  it("the web process has no system (BYPASSRLS) pool, and no pool is opened for it", async () => {
    const { dbAs, dbProcess } = await import("./client");
    expect(dbProcess()).toBe("web");
    expect(() => dbAs("system")).toThrow(/the web process has no "system" database pool/);
  });

  it("budgets: web opens app + auth, the worker app + system", async () => {
    const { DB_POOL_MAX, processPoolMax } = await import("./client");
    expect(Object.keys(DB_POOL_MAX.web).sort()).toEqual(["app", "auth"]);
    expect(Object.keys(DB_POOL_MAX.worker).sort()).toEqual(["app", "system"]);
    expect(processPoolMax("web")).toBe(14);
    expect(processPoolMax("worker")).toBe(12);
  });

  it("[P5-14] a pool's errors never expose their query, whatever PGDEBUG says (C-231, SECURITY §14)", async () => {
    // The driver reads an option we don't set from `PG<OPTION>`; `debug` makes `query` and `parameters` enumerable on
    // its errors, so they could reach a log.
    const { closeDbPools, dbAs } = await import("./client");
    vi.stubEnv("PGDEBUG", "true");
    try {
      expect(dbAs("auth").$client.options.debug).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await closeDbPools();
    }
  });

  it("[P5-12] the synthetic checks' CLI opens one auth and one system connection, nothing else (KI-272)", async () => {
    const { DB_POOL_MAX, DB_SESSION, processPoolMax } = await import("./client");
    // Better Auth mints its session (auth); the account check, heartbeat and audit row are system. No app pool,
    // and the long-running worker still has no auth pool.
    expect(DB_POOL_MAX.synthetic).toEqual({ auth: 1, system: 1 });
    expect(DB_POOL_MAX.worker).not.toHaveProperty("auth");
    // A one-off CLI: its 2 connections come out of CONNECTION_BUDGET.reserved (staging 5, production 15).
    expect(processPoolMax("synthetic")).toBe(2);
    expect(DB_SESSION.synthetic.statement_timeout).toBe(5_000);
  });

  it("[P5-12] inside the Next server only the web kind can be set (KI-272 design check)", async () => {
    const { setDbProcess, dbProcess } = await import("./client");
    const was = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = "nodejs";
    try {
      for (const kind of ["synthetic", "worker"] as const) {
        expect(() => {
          setDbProcess(kind);
        }).toThrow(/the Next.js server is always the web process/);
      }
      expect(dbProcess()).toBe("web");
    } finally {
      if (was === undefined) delete process.env.NEXT_RUNTIME;
      else process.env.NEXT_RUNTIME = was;
    }
  });
});
