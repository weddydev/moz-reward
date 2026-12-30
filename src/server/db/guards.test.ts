import { describe, expect, it, vi } from "vitest";
import { assertDemoSeedRuns } from "./demo-seed";
import { assertExtensionsAvailable, MissingExtensionError } from "./migrate";
import { assertResetAllowed } from "./reset";
import {
  assertNoPasswordOnlyStaff,
  assertSeedAllowed,
  excludeLoadSeedStaff,
  loadSeedNote,
  teamUnderInviteNote,
} from "./seed";

const LOCAL = "postgres://moz:moz@localhost:5432/moz";

describe("[P0-03] db:reset guard (never touches a remote or non-local database)", () => {
  it.each(["staging", "production", "test", undefined])("refuses APP_ENV=%s", (appEnv) => {
    expect(() => assertResetAllowed(appEnv, LOCAL)).toThrow(/APP_ENV=local/);
  });

  it.each([
    "postgres://u:p@ep-cool-123.eu-west-2.aws.neon.tech/neondb",
    "postgres://u:p@localhost.evil.example/moz", // lookalike host
    "postgres://u:p@10.0.0.5:5432/moz", // private network is still not this machine
    "postgres://u:p@localhost,db.remote.example/moz", // multi-host
    "not a url",
  ])("refuses a database that is not on this machine: %s", (url) => {
    expect(() => assertResetAllowed("local", url)).toThrow(/localhost/);
  });

  it("refuses when no database URL is set", () => {
    expect(() => assertResetAllowed("local", undefined)).toThrow(/not set/);
    expect(() => assertResetAllowed("local", "")).toThrow(/not set/);
  });

  it.each([LOCAL, "postgres://moz:moz@127.0.0.1:5432/moz", "postgres://moz:moz@[::1]:5432/moz"])(
    "allows a local database: %s",
    (url) => {
      expect(assertResetAllowed("local", url)).toBe(url);
    },
  );
});

describe("[P0-03] db:seed guard", () => {
  it("refuses production", () => {
    expect(() => {
      assertSeedAllowed("production");
    }).toThrow(/never runs in production/);
  });

  it.each(["local", "test", "staging"])("allows %s", (appEnv) => {
    expect(() => {
      assertSeedAllowed(appEnv);
    }).not.toThrow();
  });
  it.each([undefined, "", "prod", "Production", "staging "])(
    "[P3-14] refuses anything not on the allowlist (%s; security review LOW 4)",
    (appEnv) => {
      expect(() => {
        assertSeedAllowed(appEnv);
      }).toThrow(/local, test and staging only/);
    },
  );
});

describe("[P3-14] the demo seed runs in local, test and staging, never in the web process (security review LOW 4)", () => {
  it.each(["local", "test", "staging"])("allows %s from the worker and the tests", (appEnv) => {
    for (const proc of ["worker", "test"] as const)
      expect(() => {
        assertDemoSeedRuns(appEnv, proc);
      }).not.toThrow();
  });

  it("refuses production and unknown environments, and the web process anywhere", () => {
    expect(() => {
      assertDemoSeedRuns("production", "worker");
    }).toThrow(/local, test and staging only/);
    expect(() => {
      assertDemoSeedRuns("prod", "worker");
    }).toThrow(/local, test and staging only/);
    expect(() => {
      assertDemoSeedRuns("staging", "web");
    }).toThrow(/worker CLI only/);
  });

  it("[P5-12] refuses the synthetic checks' process: worker and test only (KI-272 design check)", () => {
    expect(() => {
      assertDemoSeedRuns("staging", "synthetic");
    }).toThrow(/worker CLI only/);
    expect(() => {
      assertDemoSeedRuns("staging", "worker");
    }).not.toThrow();
  });
});

describe("[P0-16] db:seed refuses to leave a password-only staff account on staging (C-07)", () => {
  it("passes when every staff/admin account has two-step verification", () => {
    expect(() => {
      assertNoPasswordOnlyStaff("staging", []);
    }).not.toThrow();
  });

  it("fails on staging with a count and the user ids, never an email (P5-07, FOLLOWUPS L220: deploy logs)", () => {
    const ids = ["0193a1b2-0000-7000-8000-000000000001", "0193a1b2-0000-7000-8000-000000000002"];
    const run = () => {
      assertNoPasswordOnlyStaff("staging", ids);
    };
    expect(run).toThrow(
      /2 staff\/admin account\(s\) have no two-step verification \(user ids: 0193a1b2-0000-7000-8000-000000000001, 0193a1b2-0000-7000-8000-000000000002\)/,
    );
    expect(run).not.toThrow(/@/);
  });

  it("only warns locally (developers create throwaway accounts)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(() => {
      assertNoPasswordOnlyStaff("local", ["0193a1b2-0000-7000-8000-000000000003"]);
    }).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("0193a1b2-0000-7000-8000-000000000003"),
    );
    warn.mockRestore();
  });
});

describe("[P2-16] db:seed leaves the load seed's staff out of the C-07 check only while a load run is live (step K)", () => {
  it("[P2-16] only with LOAD_SEED_ALLOWED=1, and never in production", () => {
    expect(excludeLoadSeedStaff("staging", "1")).toBe(true);
    expect(excludeLoadSeedStaff("local", "1")).toBe(true);
    expect(excludeLoadSeedStaff("staging", undefined)).toBe(false);
    expect(excludeLoadSeedStaff("staging", "true")).toBe(false);
    expect(excludeLoadSeedStaff("production", "1")).toBe(false);
    expect(excludeLoadSeedStaff(undefined, "1")).toBe(false);
  });

  it("[P2-16] the note is a count only (no email), and absent when none was left out", () => {
    expect(loadSeedNote(0)).toBeNull();
    const note = loadSeedNote(20) ?? "";
    expect(note).toMatch(
      /^\[db\] 20 load-seed staff account\(s\) without two-step verification left out/,
    );
    expect(note).not.toMatch(/@/);
  });
});

describe("[P5-14] W6: db:seed reports team accounts without two-step that an open invite covers", () => {
  it("a count and the user ids, never an email; absent when there are none", () => {
    expect(teamUnderInviteNote([])).toBeNull();
    const note = teamUnderInviteNote(["0193a1b2-0000-7000-8000-000000000004"]) ?? "";
    expect(note).toMatch(/^\[db\] warning: 1 active staff\/admin account\(s\)/);
    expect(note).toContain("0193a1b2-0000-7000-8000-000000000004");
    expect(note).not.toMatch(/@/);
  });
});

describe("[P0-03] PostGIS pre-check before migrating", () => {
  it("names every missing extension and how to fix it", async () => {
    const err = await assertExtensionsAvailable(async () => false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MissingExtensionError);
    expect((err as Error).message).toMatch(/postgis/);
    expect((err as Error).message).toMatch(/pnpm services:up/);
  });

  it("passes when the extensions are available", async () => {
    await expect(assertExtensionsAvailable(async () => true)).resolves.toBeUndefined();
  });
});
