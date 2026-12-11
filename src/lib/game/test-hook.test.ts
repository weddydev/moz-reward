import { describe, expect, it } from "vitest";
import { gameTestHookOn } from "./test-hook";

describe("[P4-08] gameTestHookOn (FOLLOWUPS: P4-B close security review S1)", () => {
  it("[P4-08] the game test hook exists in the local and test environments only", () => {
    expect(gameTestHookOn("local")).toBe(true);
    expect(gameTestHookOn("test")).toBe(true);
    expect(gameTestHookOn("staging")).toBe(false);
    expect(gameTestHookOn("production")).toBe(false);
  });
});
