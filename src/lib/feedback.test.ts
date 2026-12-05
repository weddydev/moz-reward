import { describe, expect, it } from "vitest";
import { googleSteps, type GoogleWords } from "./feedback";

const MODES: GoogleWords[] = ["copied", "none", "copy-yourself"];

describe("[P3-01] C-207 googleSteps: what is left on Google after Post on Google", () => {
  it("[P3-01] says the stars to choose and what to do with the words", () => {
    expect(googleSteps(4, "copied")).toBe(
      "Your words are copied. On Google, choose 4 out of 5 stars, paste, then Post.",
    );
    expect(googleSteps(4, "none")).toBe("On Google, choose 4 out of 5 stars, then Post.");
    expect(googleSteps(4, "copy-yourself")).toBe(
      "Copy your words, then open Google: choose 4 out of 5 stars, paste, then Post.",
    );
  });

  it.each(MODES)("[P3-01] COMPLIANCE §1: ratings 1 to 5 get the same text but N (%s)", (mode) => {
    const seen = [1, 2, 3, 4, 5].map((n) =>
      googleSteps(n, mode).replace(`${String(n)} out of 5`, "N out of 5"),
    );
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toContain("N out of 5 stars");
  });
});
