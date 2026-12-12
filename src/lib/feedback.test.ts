import { describe, expect, it } from "vitest";
import {
  activeChips,
  CHIP_ID,
  chipIdFor,
  CHIPS_RESERVED_MAX,
  CHIPS_TOTAL_MAX,
  chipsById,
  FEEDBACK_CHIPS,
  googleSteps,
  type GoogleWords,
  mergeChips,
  type ReviewChip,
  reviewText,
  type StoredChip,
} from "./feedback";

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

const CUSTOM: ReviewChip[] = [
  { id: "friendly-staff", label: "Friendly staff" },
  { id: "great-coffee", label: "Great coffee", retired: true },
  { id: "great-coffee-2", label: "Lovely coffee" },
  { id: "long-wait", label: "Long wait" },
];

describe("[P4-09] review chips from the content setting (MUST 6: old feedback keeps its meaning)", () => {
  it("[P4-09] chipsById/reviewText resolve a retired chip", () => {
    expect(chipsById(CUSTOM, ["great-coffee", "long-wait"])).toEqual([
      { id: "great-coffee", label: "Great coffee" },
      { id: "long-wait", label: "Long wait" },
    ]);
    expect(reviewText(CUSTOM, "  ", ["long-wait", "great-coffee"])).toBe("Great coffee, Long wait");
    expect(reviewText(CUSTOM, " Cold tea ", ["great-coffee"])).toBe("Cold tea");
  });

  it("[P4-09] chipsById: list order, unknown ids left out, no retired flag on the result", () => {
    expect(chipsById(CUSTOM, ["nope", "long-wait", "friendly-staff", "long-wait"])).toEqual([
      { id: "friendly-staff", label: "Friendly staff" },
      { id: "long-wait", label: "Long wait" },
    ]);
  });

  it("[P4-09] activeChips: the review sheet's list hides retired chips, in order", () => {
    expect(activeChips(CUSTOM)).toEqual([
      { id: "friendly-staff", label: "Friendly staff" },
      { id: "great-coffee-2", label: "Lovely coffee" },
      { id: "long-wait", label: "Long wait" },
    ]);
    expect(activeChips(FEEDBACK_CHIPS)).toEqual(FEEDBACK_CHIPS);
  });

  it("[P4-09] chipIdFor: from the label, a letter first, ≤ 40, suffixed past every taken id", () => {
    expect(chipIdFor("Friendly staff", new Set())).toBe("friendly-staff");
    expect(chipIdFor("  Café   au lait! ", new Set())).toBe("cafe-au-lait");
    expect(chipIdFor("!!!", new Set())).toBe("chip");
    expect(chipIdFor("Friendly staff", new Set(["friendly-staff"]))).toBe("friendly-staff-2");
    expect(chipIdFor("Friendly staff", new Set(["friendly-staff", "friendly-staff-2"]))).toBe(
      "friendly-staff-3",
    );
    const long = chipIdFor("a".repeat(30) + " " + "b".repeat(30), new Set());
    expect(long.length).toBeLessThanOrEqual(40);
    const taken = new Set([long]);
    const next = chipIdFor("a".repeat(30) + " " + "b".repeat(30), taken);
    expect(next).toMatch(/-2$/);
    expect(next.length).toBeLessThanOrEqual(40);
    for (const id of [long, next]) expect(id).toMatch(CHIP_ID);
  });

  it("[P4-09] mergeChips: remove retires, relabel retires + mints, new chips get fresh ids, ids never reused", () => {
    const merged = mergeChips(CUSTOM, [
      { id: "long-wait", label: "Long wait" },
      { id: "friendly-staff", label: "Friendly team" },
      { label: "Great coffee" },
      // A retired id sent back isn't revived: a new id is minted.
      { id: "great-coffee", label: "Great cake" },
    ]);
    expect(merged).toEqual([
      { id: "long-wait", label: "Long wait" },
      { id: "friendly-team", label: "Friendly team" },
      { id: "great-coffee-3", label: "Great coffee" },
      { id: "great-cake", label: "Great cake" },
      { id: "friendly-staff", label: "Friendly staff", retired: true },
      { id: "great-coffee", label: "Great coffee", retired: true },
      { id: "great-coffee-2", label: "Lovely coffee", retired: true },
    ]);
    const ids = merged.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Every id the list ever had is still there, with its label.
    for (const c of CUSTOM)
      expect(chipsById(merged, [c.id])).toEqual([{ id: c.id, label: c.label }]);
  });

  it("[P4-09] mergeChips: unchanged input keeps the list; a trimmed label is not a relabel", () => {
    const active = activeChips(CUSTOM).map((c) => ({ ...c, label: ` ${c.label} ` }));
    expect(mergeChips(CUSTOM, active)).toEqual([
      ...activeChips(CUSTOM),
      { id: "great-coffee", label: "Great coffee", retired: true },
    ]);
  });
  it("[P4-09] mergeChips past the 200 labelled entries: the oldest retired keep only their id (reserved), so a save never runs out (P4-C close L1)", () => {
    // 199 retired (newest first, as mergeChips stores them) and one active chip: the next rewording is entry 201.
    const retired: ReviewChip[] = Array.from({ length: CHIPS_TOTAL_MAX - 1 }, (_, i) => ({
      id: `old-${String(i)}`,
      label: `Old ${String(i)}`,
      retired: true,
    }));
    const full: StoredChip[] = [{ id: "kind", label: "Kind" }, ...retired];
    const merged = mergeChips(full, [{ id: "kind", label: "Kind words" }]);
    const labelled = merged.filter((c) => "label" in c);
    expect(labelled).toHaveLength(CHIPS_TOTAL_MAX);
    expect(merged[0]).toEqual({ id: "kind-words", label: "Kind words" });
    // The chip just retired keeps its label (newest first); the oldest retired drops to its id alone.
    expect(merged[1]).toEqual({ id: "kind", label: "Kind", retired: true });
    expect(merged.at(-1)).toEqual({ id: `old-${String(CHIPS_TOTAL_MAX - 2)}`, retired: true });
    // Every id stays reserved: a new chip with a reserved id's words gets a fresh one.
    const again = mergeChips(merged, [
      { id: "kind-words", label: "Kind words" },
      { label: `Old ${String(CHIPS_TOTAL_MAX - 2)}` },
    ]);
    expect(again[1]).toEqual({
      id: `old-${String(CHIPS_TOTAL_MAX - 2)}-2`,
      label: `Old ${String(CHIPS_TOTAL_MAX - 2)}`,
    });
    const ids = again.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of full) expect(ids).toContain(c.id);
    // A reserved id names no chip: it is off the sheet and out of any review text.
    expect(chipsById(again, [`old-${String(CHIPS_TOTAL_MAX - 2)}`])).toEqual([]);
    expect(activeChips(again).map((c) => c.id)).toEqual([
      "kind-words",
      `old-${String(CHIPS_TOTAL_MAX - 2)}-2`,
    ]);
  });

  it("[P4-09] mergeChips: past the reserved-id ceiling the oldest reserved ids go, so the stored list stays bounded", () => {
    const reserved: StoredChip[] = Array.from({ length: CHIPS_RESERVED_MAX }, (_, i) => ({
      id: `gone-${String(i)}`,
      retired: true as const,
    }));
    const retired: ReviewChip[] = Array.from({ length: CHIPS_TOTAL_MAX - 1 }, (_, i) => ({
      id: `old-${String(i)}`,
      label: `Old ${String(i)}`,
      retired: true,
    }));
    const merged = mergeChips(
      [{ id: "kind", label: "Kind" }, ...retired, ...reserved],
      [{ label: "Warm" }],
    );
    expect(merged.filter((c) => "label" in c)).toHaveLength(CHIPS_TOTAL_MAX);
    expect(merged.filter((c) => !("label" in c))).toHaveLength(CHIPS_RESERVED_MAX);
    // The newly reserved id comes first among the reserved; the oldest reserved one is the one dropped.
    const ids = merged.map((c) => c.id);
    expect(ids).toContain(`old-${String(CHIPS_TOTAL_MAX - 2)}`);
    expect(ids).not.toContain(`gone-${String(CHIPS_RESERVED_MAX - 1)}`);
  });
});
