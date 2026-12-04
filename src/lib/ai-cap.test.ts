import { describe, expect, it } from "vitest";
import { AI_CAP_MAX_PENCE, parseAiCap } from "./ai-cap";

describe("[P3-02] the AI daily cap read from content settings", () => {
  it.each([0, 1, 200, AI_CAP_MAX_PENCE])("%j counts as stored", (value) => {
    expect(parseAiCap(value)).toBe(value);
  });

  it.each([undefined, null, -1, 1.5, 2001, "200", {}, [], Number.NaN])(
    "%j is missing or invalid and counts as 0",
    (value) => {
      expect(parseAiCap(value)).toBe(0);
    },
  );
});
