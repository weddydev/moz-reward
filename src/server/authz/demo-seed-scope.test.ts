import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEMO_BREW_OWNER_ID,
  DEMO_BREW_SHOP_ID,
  DEMO_CUSTOMER_ID,
  DEMO_MODERATOR_ID,
  DEMO_SEED_CUSTOMER_IDS,
  DEMO_SELLER_IDS,
  type DemoSeedCustomer,
} from "@/server/demo-ids";

const state = vi.hoisted(() => ({ appEnv: "test" }));
vi.mock("@/server/env", () => ({ env: () => ({ APP_ENV: state.appEnv }) }));

const { customerScopeForDemoSeed, moderatorScopeForDemoSeed, ownerScopeForDemoSeed } =
  await import("./scope");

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

describe("[P4-10] the market seed's mints (step D1, security design check A, D)", () => {
  const KEYS = Object.keys(DEMO_SEED_CUSTOMER_IDS) as DemoSeedCustomer[];

  it("mints a customer scope for each closed key and the demo moderator, in local, test and staging", () => {
    for (const appEnv of ["local", "test", "staging"]) {
      state.appEnv = appEnv;
      g.__mozDbProcess = "worker";
      expect(customerScopeForDemoSeed("aisha")).toMatchObject({
        kind: "customer",
        userId: DEMO_CUSTOMER_ID,
      });
      expect(customerScopeForDemoSeed("jon")).toMatchObject({ userId: DEMO_SELLER_IDS.jon });
      expect(moderatorScopeForDemoSeed()).toMatchObject({
        kind: "admin",
        userId: DEMO_MODERATOR_ID,
        role: "moderator",
      });
    }
    expect(KEYS.map((k) => customerScopeForDemoSeed(k).userId)).toEqual(
      KEYS.map((k) => DEMO_SEED_CUSTOMER_IDS[k]),
    );
  });

  it("refuses a key outside the table, prototype names included", () => {
    g.__mozDbProcess = "worker";
    for (const forged of ["__proto__", "constructor", "toString", "hasOwnProperty", "", "maya"]) {
      expect(() => customerScopeForDemoSeed(forged as never)).toThrow(/not a demo seed person/);
    }
    expect(() => customerScopeForDemoSeed({} as never)).toThrow(/not a demo seed person/);
    expect(() => customerScopeForDemoSeed(DEMO_CUSTOMER_ID as never)).toThrow(
      /not a demo seed person/,
    );
    expect(Object.isFrozen(DEMO_SEED_CUSTOMER_IDS)).toBe(true);
    expect(Object.getPrototypeOf(DEMO_SEED_CUSTOMER_IDS)).toBeNull();
  });

  it("throws in production and in the web process, like ownerScopeForDemoSeed", () => {
    state.appEnv = "production";
    g.__mozDbProcess = "worker";
    expect(() => customerScopeForDemoSeed("aisha")).toThrow(/local, test and staging only/);
    expect(() => moderatorScopeForDemoSeed()).toThrow(/local, test and staging only/);
    state.appEnv = "staging";
    for (const kind of ["web", undefined]) {
      g.__mozDbProcess = kind;
      expect(() => customerScopeForDemoSeed("leo")).toThrow(/worker only/);
      expect(() => moderatorScopeForDemoSeed()).toThrow(/worker only/);
    }
    expect(moderatorScopeForDemoSeed.length).toBe(0);
  });
});
