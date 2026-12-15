import { describe, expect, it } from "vitest";
import { needsWarm, WALLET_WARM_MS } from "./warm-rules";

describe("[P5-02] the offline warm-up refreshes only what is missing or old", () => {
  it.each([
    ["nothing kept", null, true],
    ["just kept", 1_000_000, false],
    ["a moment before the limit", 1_000_000 - WALLET_WARM_MS + 1, false],
    ["at the limit", 1_000_000 - WALLET_WARM_MS, true],
    ["the clock went back", 1_000_001, true],
    ["no readable time", Number.NaN, true],
  ])("[P5-02] %s", (_what, receivedAt, want) => {
    expect(needsWarm(receivedAt, 1_000_000, WALLET_WARM_MS)).toBe(want);
  });
});
