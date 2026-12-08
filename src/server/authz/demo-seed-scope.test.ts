import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_BREW_OWNER_ID, DEMO_BREW_SHOP_ID } from "@/server/demo-ids";

const state = vi.hoisted(() => ({ appEnv: "test" }));
vi.mock("@/server/env", () => ({ env: () => ({ APP_ENV: state.appEnv }) }));

const { ownerScopeForDemoSeed } = await import("./scope");

const g = globalThis as unknown as { __mozDbProcess?: string | undefined };
const was = g.__mozDbProcess;
afterEach(() => {
  g.__mozDbProcess = was;
  state.appEnv = "test";
});

describe("[P3-14] ownerScopeForDemoSeed (step B2, security design check items 1–2)", () => {
  it("names Brew & Bloom and its demo owner only, in local, test and staging, from the worker or the tests", () => {
    for (const appEnv of ["local", "test", "staging"]) {
      for (const kind of ["worker", "test"]) {
        state.appEnv = appEnv;
        g.__mozDbProcess = kind;
        expect(ownerScopeForDemoSeed()).toMatchObject({
          kind: "shop",
          userId: DEMO_BREW_OWNER_ID,
          shopId: DEMO_BREW_SHOP_ID,
          role: "owner",
        });
      }
    }
  });

  it("throws in production, whatever the process", () => {
    state.appEnv = "production";
    for (const kind of ["worker", "test", "web", undefined]) {
      g.__mozDbProcess = kind;
      expect(() => ownerScopeForDemoSeed()).toThrow(/local, test and staging only/);
    }
  });

  it("throws in the web process (an unset process is the web), even on staging", () => {
    for (const appEnv of ["local", "staging"]) {
      for (const kind of ["web", undefined]) {
        state.appEnv = appEnv;
        g.__mozDbProcess = kind;
        expect(() => ownerScopeForDemoSeed()).toThrow(/worker only/);
      }
    }
  });

  it("takes no argument, so no caller can point it at another shop or person", () => {
    expect(ownerScopeForDemoSeed.length).toBe(0);
  });
});
