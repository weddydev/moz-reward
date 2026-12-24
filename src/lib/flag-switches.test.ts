import { describe, expect, it } from "vitest";
import { FLAG_STOP, flagEnvName, flagInEffect, type FlagState } from "./flag-switches";

const f = (over: Partial<FlagState>): FlagState => ({
  key: "marketplace",
  stored: null,
  env: null,
  problem: null,
  on: false,
  version: null,
  ...over,
});

describe("[P5-14] what is in effect for a flag", () => {
  it.each([
    [{}, false],
    [{ stored: true }, true],
    [{ stored: false }, false],
    [{ stored: true, env: false }, false],
    [{ stored: false, env: true }, true],
    [{ stored: true, problem: "no page" }, false],
    [{ stored: true, env: true, problem: "no page" }, false],
    // The database reads its own row when a game starts: an env "true" alone pays nothing.
    [{ key: "game_rewards", stored: false, env: true }, false],
    [{ key: "game_rewards", stored: null, env: true }, false],
    [{ key: "game_rewards", stored: true, env: true }, true],
    [{ key: "game_rewards", stored: true, env: false }, false],
    [{ key: "game_rewards", stored: true }, true],
    // Only the worker reads this one, so this server's setting says nothing: the stored value is shown.
    [{ key: "broadcasts_paused", stored: false, env: true }, false],
    [{ key: "broadcasts_paused", stored: null, env: true }, false],
    [{ key: "broadcasts_paused", stored: true, env: false }, true],
    [{ key: "broadcasts_paused", stored: true, env: true }, true],
    [{ key: "game_paused", stored: false, env: true }, true],
  ] as const)("[P5-14] %j → %s", (over, on) => {
    expect(flagInEffect(f(over))).toBe(on);
  });

  it("[P5-14] the pauses stop by turning on, everything else by turning off", () => {
    const stopsByOn = Object.entries(FLAG_STOP).flatMap(([k, v]) => (v ? [k] : []));
    expect(stopsByOn).toEqual(["game_paused", "broadcasts_paused"]);
    expect(flagEnvName("game_paused")).toBe("FLAG_GAME_PAUSED");
  });
});
