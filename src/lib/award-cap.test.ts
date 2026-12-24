import { describe, expect, it } from "vitest";
import {
  AWARD_CAP_DEFAULT,
  awardCapAbroad,
  awardCapInput,
  awardCapTarget,
  parseAwardCap,
  poundsToCapPence,
  textToCapGold,
} from "./award-cap";

const ok = (v: unknown): boolean => awardCapInput.safeParse(v).success;

describe("award cap (C-97, P2-15 plan §5)", () => {
  it("[P2-15] accepts exactly award_cap()'s bounds: pence 100–10,000,000 and gold 1–100,000, ±1 at each edge", () => {
    expect(ok({ pence: 100, gold: 1 })).toBe(true);
    expect(ok({ pence: 10_000_000, gold: 100_000 })).toBe(true);
    expect(ok({ pence: 99, gold: 1 })).toBe(false);
    expect(ok({ pence: 10_000_001, gold: 1 })).toBe(false);
    expect(ok({ pence: 100, gold: 0 })).toBe(false);
    expect(ok({ pence: 100, gold: 100_001 })).toBe(false);
  });

  it("[P2-15] refuses fractions, strings, missing and extra fields, with the field's own message", () => {
    expect(ok({ pence: 100.5, gold: 1 })).toBe(false);
    expect(ok({ pence: "100", gold: 1 })).toBe(false);
    expect(ok({ pence: 100 })).toBe(false);
    expect(ok({ pence: 100, gold: 1, extra: 1 })).toBe(false);
    const res = awardCapInput.safeParse({ pence: 99, gold: 0 });
    expect(res.success).toBe(false);
    const message = (field: string) =>
      res.error?.issues.find((i) => i.path[0] === field)?.message ?? "";
    expect(message("pence")).toMatch(/£1\.00 to £100,000\.00/);
    expect(message("gold")).toMatch(/1 to 100,000/);
  });

  it("[P2-15] reads a stored value as award_cap() does: anything invalid or missing gives £500 / 500 gold", () => {
    expect(parseAwardCap({ pence: 25_000, gold: 250 })).toEqual({ pence: 25_000, gold: 250 });
    for (const bad of [
      undefined,
      null,
      5,
      [],
      {},
      { pence: 99, gold: 5 },
      { pence: 100, gold: 0 },
    ]) {
      expect(parseAwardCap(bad), JSON.stringify(bad)).toEqual(AWARD_CAP_DEFAULT);
    }
    // award_cap() ignores keys it doesn't read; so does the parse.
    expect(parseAwardCap({ pence: 100, gold: 1, note: "x" })).toEqual({ pence: 100, gold: 1 });
  });

  it("[P2-15] the form's pounds → pence and gold text, within the bounds only", () => {
    expect(poundsToCapPence("1")).toBe(100);
    expect(poundsToCapPence("£1.00")).toBe(100);
    expect(poundsToCapPence("0.99")).toBeNull();
    expect(poundsToCapPence("100,000.00")).toBe(10_000_000);
    expect(poundsToCapPence("100000.01")).toBeNull();
    expect(poundsToCapPence("12.345")).toBeNull();
    expect(poundsToCapPence("abc")).toBeNull();
    expect(textToCapGold("1")).toBe(1);
    expect(textToCapGold("100,000")).toBe(100_000);
    expect(textToCapGold("0")).toBeNull();
    expect(textToCapGold("100001")).toBeNull();
    expect(textToCapGold("1.5")).toBeNull();
  });

  it("[P2-15] the step-up target names the exact new values (a grant for one cap can't save another)", () => {
    expect(awardCapTarget({ pence: 50_000, gold: 500 })).toBe("award-cap:50000:500");
    expect(awardCapTarget({ pence: 50_000, gold: 501 })).not.toBe(
      awardCapTarget({ pence: 50_000, gold: 500 }),
    );
    expect(awardCapTarget({ pence: 50_001, gold: 500 })).not.toBe(
      awardCapTarget({ pence: 50_000, gold: 500 }),
    );
  });
});

describe("[P5-14] the cap at a shop outside the UK", () => {
  it("[P5-14] is the pounds times each currency's round factor, held at what an amount may reach", () => {
    expect(awardCapAbroad(50_000)).toEqual(["SAR\u00a02,500", "₹50,000", "PKR\u00a0100,000"]);
    expect(awardCapAbroad(12_345)).toEqual(["SAR\u00a0617.25", "₹12,345", "PKR\u00a024,690"]);
    expect(awardCapAbroad(10_000_000)).toEqual([
      "SAR\u00a0100,000",
      "₹100,000",
      "PKR\u00a0100,000",
    ]);
  });
});
