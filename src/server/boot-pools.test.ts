import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbClient from "@/server/db/client";

/**
 * fu-A-p512host D: the env schema lets DATABASE_URL_AUTH be missing, because the worker container no longer gets it.
 * Which process needs it is decided at boot, by the pools that process opens: the web process and the synthetic
 * checks still refuse to start without it. The database itself is a stub that answers "a plain data role".
 */
const state = vi.hoisted(
  (): { kind: "web" | "worker" | "synthetic"; env: Record<string, unknown> } => ({
    kind: "web",
    env: {},
  }),
);
vi.mock("@/server/env", () => ({ env: () => state.env }));
vi.mock("@/server/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof DbClient>()),
  dbProcess: () => state.kind,
}));
vi.mock("postgres", () => ({
  default: (url: string) => {
    const name = new URL(url).username;
    const row = {
      name,
      superuser: false,
      bypassRls: name === "moz_worker",
      ownsTables: false,
      canCreate: false,
      memberOf: [name],
      createRole: false,
      createDb: false,
      replication: false,
      builtinMemberOf: [],
      rlsHelperCanLogin: false,
    };
    return Object.assign(() => Promise.resolve([row]), { end: () => Promise.resolve() });
  },
}));

const { runBootChecks } = await import("./boot");

beforeEach(() => {
  state.env = {
    APP_ENV: "test",
    DATABASE_URL: "postgres://moz_app@db/moz",
    DATABASE_URL_WORKER: "postgres://moz_worker@db/moz",
  };
});

describe("[P5-12] a process without the auth login (fu-A-p512host D)", () => {
  it("[P5-12] the worker starts without DATABASE_URL_AUTH", async () => {
    state.kind = "worker";
    await expect(runBootChecks()).resolves.toBeUndefined();
  });

  it.each(["web", "synthetic"] as const)(
    "[P5-12] the %s process refuses to start without it",
    async (kind) => {
      state.kind = kind;
      await expect(runBootChecks()).rejects.toThrow(
        `DATABASE_URL_AUTH is not set (the ${kind} process needs it`,
      );
      state.env.DATABASE_URL_AUTH = "postgres://moz_auth@db/moz";
      await expect(runBootChecks()).resolves.toBeUndefined();
    },
  );
});
