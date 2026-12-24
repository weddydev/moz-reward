import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/server/testing/test-api", () => ({ testTokenPresent: () => false }));
vi.mock("./flags", () => ({ isEnabled: vi.fn() }));

const { forcedOnByTest, TEST_FLAGS_HEADER, TEST_STORED_FLAGS_HEADER } =
  await import("./flags-request");

const h = (value?: string): Headers =>
  new Headers(value === undefined ? {} : { [TEST_FLAGS_HEADER]: value });

describe("[P4-08] request-scoped flag override for E2E (FOLLOWUPS P4-B close S3)", () => {
  it("names the flags only when the test-API walls passed", () => {
    expect([...forcedOnByTest(h("game_paused, marketplace"), true)]).toEqual([
      "game_paused",
      "marketplace",
    ]);
    expect(forcedOnByTest(h("game_paused"), false).size).toBe(0);
  });

  it("an absent, empty or oversized header turns nothing on", () => {
    expect(forcedOnByTest(h(), true).size).toBe(0);
    expect(forcedOnByTest(h(" , "), true).size).toBe(0);
    expect(forcedOnByTest(h(`game_paused,${"x".repeat(200)}`), true).size).toBe(0);
  });

  it("[P5-14] the flags read as stored come from their own header, behind the same walls", () => {
    const stored = new Headers({ [TEST_STORED_FLAGS_HEADER]: "marketplace" });
    expect([...forcedOnByTest(stored, true, TEST_STORED_FLAGS_HEADER)]).toEqual(["marketplace"]);
    expect(forcedOnByTest(stored, false, TEST_STORED_FLAGS_HEADER).size).toBe(0);
    // Neither header does the other's work.
    expect(forcedOnByTest(stored, true).size).toBe(0);
    expect(forcedOnByTest(h("marketplace"), true, TEST_STORED_FLAGS_HEADER).size).toBe(0);
  });
});
