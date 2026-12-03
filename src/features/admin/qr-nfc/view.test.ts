import { describe, expect, it } from "vitest";
import { batchProgress, batchShopsLine, pluralTags } from "./view";

describe("[P2-14] admin QR & NFC wording", () => {
  it("lists a batch's tags by state in lifecycle order, skipping empty states", () => {
    expect(batchProgress({ active: 3, generated: 2, shipped: 1 })).toBe(
      "2 generated · 1 shipped · 3 active",
    );
    expect(batchProgress({ replaced: 1, active: 1 })).toBe("1 active · 1 replaced");
    expect(batchProgress({})).toBe("No tags yet");
  });

  it("names up to three shops, then counts the rest", () => {
    expect(batchShopsLine(["AAAAAA"])).toBe("AAAAAA");
    expect(batchShopsLine(["A", "B", "C"])).toBe("A, B, C");
    expect(batchShopsLine(["A", "B", "C", "D", "E"])).toBe("A, B, C + 2 more");
  });

  it("says tag or tags", () => {
    expect(pluralTags(1)).toBe("1 tag");
    expect(pluralTags(500)).toBe("500 tags");
  });
});
