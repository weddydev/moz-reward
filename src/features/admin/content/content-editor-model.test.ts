import { describe, expect, it } from "vitest";
import { CHIP_NUDGE_MESSAGE } from "@/lib/content-settings";
import {
  bannerTextErrors,
  categoryErrors,
  chipErrors,
  countText,
  moveItem,
  newCategorySlug,
  parseGameFields,
  phraseLines,
  phraseListErrors,
} from "./content-editor-model";

describe("[P4-09] content editor model", () => {
  it("[P4-09] counts read like the brief: 1,000 of 2,000", () => {
    expect(countText(1000, 2000)).toBe("1,000 of 2,000");
    expect(countText(0, 500)).toBe("0 of 500");
  });

  it("[P4-09] one phrase per line: trimmed, blank lines dropped, line numbers kept", () => {
    expect(phraseLines("  vape \n\n\nknife\n  ")).toEqual([
      { text: "vape", line: 1 },
      { text: "knife", line: 4 },
    ]);
    expect(phraseLines("")).toEqual([]);
  });

  it("[P4-09] an empty list is fine; 2,000 is fine, 2,001 is refused", () => {
    expect(phraseListErrors([], { max: 2000, maxLength: 60 })).toEqual([]);
    const lines = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ text: `term${String(i)}x`, line: i + 1 }));
    // Letters only, so leetspeak folding can't make two of them one term.
    const letters = (i: number): string =>
      i < 26 ? String.fromCharCode(97 + i) : letters(Math.floor(i / 26) - 1) + letters(i % 26);
    const ok = Array.from({ length: 2000 }, (_, i) => ({ text: `w${letters(i)}`, line: i + 1 }));
    expect(phraseListErrors(ok, { max: 2000, maxLength: 60 })).toEqual([]);
    expect(phraseListErrors(lines(2001), { max: 2000, maxLength: 60 })[0]).toBe(
      "Up to 2,000 lines: this has 2,001.",
    );
  });

  it("[P4-09] normalised duplicates name both lines; too long and empty-once-normalised are refused", () => {
    const errors = phraseListErrors(
      [
        { text: "Vape", line: 1 },
        { text: "knife", line: 2 },
        { text: "v4pe", line: 4 },
        { text: "x".repeat(61), line: 5 },
        { text: "!!!", line: 6 },
      ],
      { max: 2000, maxLength: 60 },
    );
    expect(errors).toContain('Line 4: "v4pe" is the same as line 1 ("Vape") once normalised.');
    expect(errors).toContain("Line 5: up to 60 characters.");
    expect(errors).toContain('Line 6: "!!!" has no letters or numbers to match.');
  });

  it("[P4-09] categories: a name each, 1 to 30 of them", () => {
    expect(
      categoryErrors([{ label: "Fashion" }, { label: " " }, { label: "x".repeat(41) }]),
    ).toEqual({ rows: [undefined, "Enter a name.", "Up to 40 characters."], form: undefined });
    expect(categoryErrors([]).form).toBe("Keep at least one category.");
    expect(categoryErrors(Array.from({ length: 31 }, () => ({ label: "A" }))).form).toBe(
      "Up to 30 categories.",
    );
  });

  it("[P4-09] a new category's slug: lower-case words joined by _, a letter first, never taken", () => {
    expect(newCategorySlug("Garden & Tools", new Set())).toBe("garden_tools");
    expect(newCategorySlug("Garden & Tools", new Set(["garden_tools"]))).toBe("garden_tools_2");
    expect(newCategorySlug("123", new Set())).toBe("category");
    expect(newCategorySlug("Café crème", new Set())).toBe("cafe_creme");
    expect(newCategorySlug("a".repeat(60), new Set())).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });

  it("[P4-09] chips: a phrase each, unique in any case, never nudging, 1 to 20 (NOTE 14)", () => {
    const { rows, form } = chipErrors([
      { label: "Friendly staff" },
      { label: "friendly STAFF" },
      { label: "5 stars" },
      { label: "Free coffee" },
      { label: "" },
      { label: "x".repeat(31) },
    ]);
    expect(form).toBeUndefined();
    expect(rows).toEqual([
      undefined,
      "Another chip already says this.",
      CHIP_NUDGE_MESSAGE,
      CHIP_NUDGE_MESSAGE,
      "Enter a phrase.",
      "Up to 30 characters.",
    ]);
    expect(chipErrors([]).form).toBe("Keep at least one chip.");
    expect(
      chipErrors(Array.from({ length: 21 }, (_, i) => ({ label: "a".repeat(i + 1) }))).form,
    ).toBe("Up to 20 chips.");
  });

  it("[P4-09] P4-C close: security L1–L3: hidden characters and link-like chips are field errors in words", () => {
    const hidden = "Remove the hidden or control character.";
    const link = "No links, web or email addresses.";
    expect(
      chipErrors([
        { label: "Clean\u200B" },
        { label: "moz.co.uk" },
        { label: "Gold bars" },
        { label: "Cosy space" },
      ]).rows,
    ).toEqual([hidden, link, CHIP_NUDGE_MESSAGE, undefined]);
    expect(categoryErrors([{ label: "Cafe\u202Etxt" }, { label: "Fashion" }]).rows).toEqual([
      hidden,
      undefined,
    ]);
    expect(
      bannerTextErrors({ molten: { name: "Mol\u200Bten", headline: "Fine" } })["molten"],
    ).toEqual({ name: hidden });
  });

  it("[P4-09] banner texts: name and headline required, bounded, and only characters the banner font has", () => {
    const errors = bannerTextErrors({
      molten: { name: "", headline: "Fine" },
      vault: { name: "x".repeat(25), headline: "Coffee ☕ time" },
      ingot: { name: "Gold", headline: "y".repeat(61) },
    });
    expect(errors["molten"]).toEqual({ name: "Enter a name." });
    expect(errors["vault"]).toEqual({
      name: "Up to 24 characters.",
      headline: "The banner can't show ☕: use letters, numbers and punctuation.",
    });
    expect(errors["ingot"]).toEqual({ headline: "Up to 60 characters." });
  });

  it("[P4-09] game settings: whole numbers in their bounds, the highest threshold not below the lowest", () => {
    expect(
      parseGameFields({
        eligiblePlaysPerDay: "10",
        bonusMaxGold: "50",
        thresholdMin: "5",
        thresholdMax: "200",
      }),
    ).toEqual({
      value: { eligiblePlaysPerDay: 10, bonusMaxGold: 50, thresholdMin: 5, thresholdMax: 200 },
      errors: {},
    });
    const bad = parseGameFields({
      eligiblePlaysPerDay: "11",
      bonusMaxGold: "2.5",
      thresholdMin: "300",
      thresholdMax: "200",
    });
    expect(bad.value).toBeUndefined();
    expect(bad.errors).toEqual({
      eligiblePlaysPerDay: "Enter a whole number from 1 to 10.",
      bonusMaxGold: "Enter a whole number from 1 to 100.",
      thresholdMax: "The highest threshold can't be below the lowest.",
    });
    expect(
      parseGameFields({
        eligiblePlaysPerDay: "",
        bonusMaxGold: "1",
        thresholdMin: "1",
        thresholdMax: "1001",
      }).errors,
    ).toEqual({
      eligiblePlaysPerDay: "Enter a whole number from 1 to 10.",
      thresholdMax: "Enter a whole number from 1 to 1,000.",
    });
  });

  it("[P4-09] up and down move one place and stop at the ends", () => {
    expect(moveItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});
