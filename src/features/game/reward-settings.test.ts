import { describe, expect, it } from "vitest";
import { parseRewardFields, rewardHints } from "./reward-settings";

const bounds = { thresholdMin: 5, thresholdMax: 200, bonusMaxGold: 50 };
const saved = { enabled: false, threshold: 20, bonusGold: 10 };

describe("[P4-07] the owner's game reward fields (Loyalty page)", () => {
  it("[P4-07] off sends the saved threshold and bonus, whatever is typed", () => {
    expect(parseRewardFields({ on: false, threshold: "x", bonus: "999" }, bounds, saved)).toEqual({
      ok: true,
      value: { enabled: false, threshold: 20, bonusGold: 10 },
    });
  });

  it("[P4-07] on: the threshold is accepted at 5 and 200 and refused at 4 and 201", () => {
    for (const t of ["5", "200", " 37 "]) {
      expect(parseRewardFields({ on: true, threshold: t, bonus: "10" }, bounds, saved)).toEqual({
        ok: true,
        value: { enabled: true, threshold: Number(t), bonusGold: 10 },
      });
    }
    for (const t of ["4", "201", "0", "", "20.5", "-5", "1e2", "abc"]) {
      expect(parseRewardFields({ on: true, threshold: t, bonus: "10" }, bounds, saved)).toEqual({
        ok: false,
        errors: { threshold: "Choose a score from 5 to 200." },
      });
    }
  });

  it("[P4-07] on: the bonus is accepted at 1 and 50 and refused at 0 and 51", () => {
    for (const b of ["1", "50"]) {
      expect(parseRewardFields({ on: true, threshold: "20", bonus: b }, bounds, saved)).toEqual({
        ok: true,
        value: { enabled: true, threshold: 20, bonusGold: Number(b) },
      });
    }
    for (const b of ["0", "51", "", "5.5"]) {
      expect(parseRewardFields({ on: true, threshold: "20", bonus: b }, bounds, saved)).toEqual({
        ok: false,
        errors: { bonusGold: "Choose a bonus from 1 to 50 gold." },
      });
    }
  });

  it("[P4-07] both fields wrong → both messages", () => {
    expect(parseRewardFields({ on: true, threshold: "1", bonus: "60" }, bounds, saved)).toEqual({
      ok: false,
      errors: {
        threshold: "Choose a score from 5 to 200.",
        bonusGold: "Choose a bonus from 1 to 50 gold.",
      },
    });
  });

  it("[P4-07] the hints state the platform's bounds", () => {
    expect(rewardHints(bounds)).toEqual({
      threshold: "5–200. The score a member must reach in one game.",
      bonusGold: "1–50 gold. Paid at most once a day to each member.",
    });
  });
});
