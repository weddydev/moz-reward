import { describe, expect, it } from "vitest";
import { envOverride, FLAG_KEYS } from "./flags";

describe("[P0-14] feature flag env override (FLAG_<KEY> wins over the DB)", () => {
  it.each(["true", "1", "on", " TRUE ", "On"])("%j forces the flag on", (raw) => {
    expect(envOverride("game_rewards", { FLAG_GAME_REWARDS: raw })).toBe(true);
  });

  it.each(["false", "0", "off", " Off ", "no", "Disabled"])("%j forces the flag off", (raw) => {
    expect(envOverride("game_rewards", { FLAG_GAME_REWARDS: raw })).toBe(false);
  });

  it("leaves the DB in charge when unset, empty or unrecognised", () => {
    expect(envOverride("game_rewards", {})).toBeUndefined();
    expect(envOverride("game_rewards", { FLAG_GAME_REWARDS: "" })).toBeUndefined();
    expect(envOverride("game_rewards", { FLAG_GAME_REWARDS: "yes please" })).toBeUndefined();
  });

  it("[P3-02] ai_review_help can only be forced off: true is ignored", () => {
    for (const raw of ["true", "1", "on"])
      expect(envOverride("ai_review_help", { FLAG_AI_REVIEW_HELP: raw })).toBeUndefined();
    expect(envOverride("ai_review_help", { FLAG_AI_REVIEW_HELP: "off" })).toBe(false);
  });

  it("[P3-14] ai_review_help fails safe: any other set value forces it off, unset or empty leaves the DB", () => {
    for (const raw of ["no", "disabled", "nope", " N "])
      expect(envOverride("ai_review_help", { FLAG_AI_REVIEW_HELP: raw })).toBe(false);
    expect(envOverride("ai_review_help", {})).toBeUndefined();
    expect(envOverride("ai_review_help", { FLAG_AI_REVIEW_HELP: "  " })).toBeUndefined();
  });

  it("reads only the variable for that key", () => {
    expect(envOverride("ai_review_help", { FLAG_GAME_REWARDS: "true" })).toBeUndefined();
    expect(FLAG_KEYS).toContain("ai_review_help");
  });

  it("[P4-01] marketplace is forced off in production whatever the env or DB says (C-213: P4-05 lifts it)", () => {
    expect(envOverride("marketplace", { APP_ENV: "production" })).toBe(false);
    expect(envOverride("marketplace", { APP_ENV: "production", FLAG_MARKETPLACE: "true" })).toBe(
      false,
    );
    expect(envOverride("marketplace", { APP_ENV: "staging" })).toBeUndefined();
    expect(envOverride("marketplace", { APP_ENV: "staging", FLAG_MARKETPLACE: "on" })).toBe(true);
    expect(envOverride("game_rewards", { APP_ENV: "production" })).toBeUndefined();
  });
});
