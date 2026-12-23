import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ transactions: 0 }));
vi.mock("@/server/env", () => ({ env: () => ({ APP_ENV: "staging" }) }));
// Nothing may reach the database when the guard refuses: each call is counted.
const refuse = () => {
  state.transactions += 1;
  return Promise.reject(new Error("no database in unit tests"));
};
vi.mock("@/server/repos/_base", () => ({ transaction: refuse, withScope: refuse }));

const { sendFanoutAnnouncement } = await import("./load-fanout");
const { sendLoadOffers } = await import("./load-offers");

const g = globalThis as unknown as { __mozDbProcess?: string | undefined };
const was = g.__mozDbProcess;
afterEach(() => {
  g.__mozDbProcess = was;
  state.transactions = 0;
});

/** P5-12 synthetic review LOW 1: the load owners' scopes are minted in the worker (or the tests) only. */
describe.each([
  ["the fan-out announcement", sendFanoutAnnouncement],
  ["the load offers", () => sendLoadOffers(new Date("2026-12-23T10:00:00Z"))],
])("[P5-14] %s runs in the worker process only", (_what, send) => {
  it("refuses in the web process (an unset process is the web) and in the synthetic checks' CLI", async () => {
    for (const kind of ["web", undefined, "synthetic"]) {
      g.__mozDbProcess = kind;
      await expect(send()).rejects.toThrow(/in the worker only/);
    }
    expect(state.transactions).toBe(0);
  });

  it("goes on to the database from the worker or the tests", async () => {
    for (const kind of ["worker", "test"]) {
      g.__mozDbProcess = kind;
      await expect(send()).rejects.toThrow(/no database in unit tests/);
    }
    expect(state.transactions).toBe(2);
  });
});
