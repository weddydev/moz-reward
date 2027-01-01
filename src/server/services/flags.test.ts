import { describe, expect, it } from "vitest";
import { LEGAL_PAGES } from "@/content/legal";
import { envOverride, FLAG_KEYS, marketplaceBootProblem, marketplaceLegalProblem } from "./flags";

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

  it("[P5-13] review_access can only be forced off (W7): true is ignored, anything else set is off", () => {
    for (const raw of ["true", "1", "on", ""])
      expect(envOverride("review_access", { FLAG_REVIEW_ACCESS: raw })).toBeUndefined();
    for (const raw of ["false", "off", "maybe"])
      expect(envOverride("review_access", { FLAG_REVIEW_ACCESS: raw })).toBe(false);
  });

  it("reads only the variable for that key", () => {
    expect(envOverride("ai_review_help", { FLAG_GAME_REWARDS: "true" })).toBeUndefined();
    expect(FLAG_KEYS).toContain("ai_review_help");
  });

  it("[P4-05] the production hard guard is gone (C-213): FLAG_MARKETPLACE works as for any flag", () => {
    expect(envOverride("marketplace", { APP_ENV: "production" })).toBeUndefined();
    expect(envOverride("marketplace", { APP_ENV: "production", FLAG_MARKETPLACE: "true" })).toBe(
      true,
    );
    expect(envOverride("marketplace", { APP_ENV: "production", FLAG_MARKETPLACE: "off" })).toBe(
      false,
    );
  });
});

describe("[P4-05] the marketplace legal-pages check (C-213, COMPLIANCE §4)", () => {
  const { "prohibited-items": _gone, ...withoutProhibited } = LEGAL_PAGES;
  const prod = { APP_ENV: "production" };
  /** The pages as they will be once the solicitor signs them off (H-74): present and no longer drafts. */
  const signedOff = Object.fromEntries(
    Object.entries(LEGAL_PAGES).map(([slug, page]) => [slug, page && { ...page, draft: false }]),
  );
  const DRAFTS =
    "The marketplace can't be turned on until its legal pages are signed off. Still a draft (H-74): /legal/marketplace-rules, /legal/prohibited-items, /legal/reporting-and-complaints.";

  it("production with every page signed off: no problem", () => {
    expect(marketplaceLegalProblem(prod, signedOff)).toBeNull();
    expect(
      marketplaceBootProblem(true, { ...prod, FLAG_MARKETPLACE: "true" }, signedOff),
    ).toBeNull();
  });

  it("production with all three pages present but still drafts (as shipped): refused, naming each draft", () => {
    expect(marketplaceLegalProblem(prod)).toBe(DRAFTS);
    expect(marketplaceBootProblem(true, prod)).toBe(`marketplace flag is on: ${DRAFTS}`);
    expect(marketplaceBootProblem(false, { ...prod, FLAG_MARKETPLACE: "on" })).toBe(
      `marketplace flag is on: ${DRAFTS}`,
    );
    expect(marketplaceBootProblem(false, prod)).toBeNull();
    // Staging and the laptops run the drafts.
    expect(marketplaceLegalProblem({ APP_ENV: "staging" })).toBeNull();
  });

  it("production with a page missing: the reason names the missing address", () => {
    expect(marketplaceLegalProblem(prod, withoutProhibited)).toBe(
      "The marketplace can't be turned on until its legal pages are live. Missing: /legal/prohibited-items.",
    );
  });

  it.each(["local", "test", "staging", undefined])(
    "APP_ENV %j is never refused (the drafts are reviewed on staging)",
    (appEnv) => {
      expect(marketplaceLegalProblem({ APP_ENV: appEnv }, {})).toBeNull();
    },
  );

  it("the boot check stops a production server only while the flag is on (DB row or FLAG_MARKETPLACE)", () => {
    expect(marketplaceBootProblem(true, prod, withoutProhibited)).toMatch(
      /^marketplace flag is on: .*\/legal\/prohibited-items/,
    );
    expect(
      marketplaceBootProblem(false, { ...prod, FLAG_MARKETPLACE: "on" }, withoutProhibited),
    ).toMatch(/^marketplace flag is on/);
    expect(marketplaceBootProblem(false, prod, withoutProhibited)).toBeNull();
    // The env forcing it off wins over a DB row left on.
    expect(
      marketplaceBootProblem(true, { ...prod, FLAG_MARKETPLACE: "off" }, withoutProhibited),
    ).toBeNull();
    expect(marketplaceBootProblem(true, { APP_ENV: "staging" }, withoutProhibited)).toBeNull();
  });
});
