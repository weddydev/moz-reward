import { describe, expect, it } from "vitest";
import { bestKey, readBest, recordScore } from "./best";

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => {
      m.clear();
    },
    key: () => null,
    get length() {
      return m.size;
    },
  };
}

describe("[P4-06] personal best on this device", () => {
  it("[P4-06] starts at 0, keeps the highest score, says when a score is a new best", () => {
    const s = memory();
    const key = bestKey("user-1");
    expect(readBest(s, key)).toBe(0);
    expect(recordScore(s, key, 5)).toEqual({ best: 5, isNew: true });
    expect(recordScore(s, key, 3)).toEqual({ best: 5, isNew: false });
    expect(recordScore(s, key, 5)).toEqual({ best: 5, isNew: false });
    expect(recordScore(s, key, 1_234)).toEqual({ best: 1_234, isNew: true });
    expect(readBest(s, key)).toBe(1_234);
  });

  it("[P4-06] each account on a shared device has its own best", () => {
    const s = memory();
    recordScore(s, bestKey("a"), 9);
    expect(readBest(s, bestKey("b"))).toBe(0);
  });

  it("[P4-06] a score of 0 is not a new best; junk or blocked storage reads as 0 and never throws", () => {
    const s = memory();
    expect(recordScore(s, bestKey("u"), 0)).toEqual({ best: 0, isNew: false });
    s.setItem(bestKey("u"), "lots");
    expect(readBest(s, bestKey("u"))).toBe(0);
    s.setItem(bestKey("u"), "-4");
    expect(readBest(s, bestKey("u"))).toBe(0);
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
    } as unknown as Storage;
    expect(readBest(blocked, "k")).toBe(0);
    expect(recordScore(blocked, "k", 4)).toEqual({ best: 4, isNew: true });
    expect(readBest(null, "k")).toBe(0);
  });
});
