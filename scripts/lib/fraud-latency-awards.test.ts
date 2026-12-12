import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ appEnv: "test", requests: 0 }));
vi.mock("@/server/env", () => ({ env: () => ({ APP_ENV: state.appEnv }) }));
// Nothing may reach the services when the guard refuses: each call is counted.
vi.mock("@/server/repos/_base", () => ({
  transaction: () => {
    state.requests += 1;
    return Promise.reject(new Error("no database in unit tests"));
  },
}));

const { makeProbeAwards } = await import("./fraud-latency-awards");

const g = globalThis as unknown as { __mozDbProcess?: string | undefined };
const was = g.__mozDbProcess;
afterEach(() => {
  g.__mozDbProcess = was;
  state.appEnv = "test";
  state.requests = 0;
});

const ID = "0199d3e0-0000-7000-8000-000000000011";
const probe = () =>
  makeProbeAwards({ shopId: ID, approverId: ID, ownerId: ID, customerIds: [ID], n: 1 });

describe("[P4-08] makeProbeAwards guards itself (delta security review L1)", () => {
  it("[P4-08] refuses outside staging and test, whatever the process, before any scope is used", async () => {
    for (const appEnv of ["production", "local", "preview", ""]) {
      for (const kind of ["worker", "test"]) {
        state.appEnv = appEnv;
        g.__mozDbProcess = kind;
        await expect(probe()).rejects.toThrow(/staging and tests only/);
      }
    }
    expect(state.requests).toBe(0);
  });

  it("[P4-08] refuses in the web process (an unset process is the web), even on staging", async () => {
    for (const kind of ["web", undefined]) {
      state.appEnv = "staging";
      g.__mozDbProcess = kind;
      await expect(probe()).rejects.toThrow(/not the web process/);
    }
    expect(state.requests).toBe(0);
  });

  it("[P4-08] staging or test from the worker or the tests: goes on to the request service", async () => {
    for (const appEnv of ["staging", "test"]) {
      for (const kind of ["worker", "test"]) {
        state.appEnv = appEnv;
        g.__mozDbProcess = kind;
        await expect(probe()).rejects.toThrow(/no database in unit tests/);
      }
    }
    expect(state.requests).toBe(4);
  });
});
