import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CONTENT_SETTING_INPUTS, CONTENT_SETTING_SCHEMAS } from "@/lib/content-settings";
import {
  CHIPS_ACTIVE_MAX,
  CHIPS_RESERVED_MAX,
  CHIPS_TOTAL_MAX,
  mergeChips,
  type ReviewChip,
} from "@/lib/feedback";
import { cached } from "@/server/cache";
import { scrubAuditMeta } from "./audit";
import { CONTENT_SETTING_TTL_S } from "./content-settings";
import { AUDIT_DIFF_MAX, keywordAuditDiff, listFingerprint } from "./content-settings-admin";
import type { Redis } from "ioredis";

const plainHex = (list: readonly string[]) =>
  createHash("sha256")
    .update(JSON.stringify([...list].sort()))
    .digest("hex");

describe("[P4-09] content settings editor: the keyword audit (SHOULD 13)", () => {
  it("[P4-09] keyword audit hash = sha-256 of canonical sorted list and survives scrubAuditMeta unchanged", () => {
    const list = ["vape", "Knife", "aerosol paint"];
    expect(listFingerprint(list).replaceAll(":", "")).toBe(plainHex(list));
    // Order doesn't matter: the list is sorted before hashing.
    expect(listFingerprint([...list].reverse())).toBe(listFingerprint(list));
    // A list whose plain hex holds a run of 7+ digits (the scrubber's phone-number rule) still survives whole.
    let digits: string[] | undefined;
    for (let i = 0; i < 5_000 && !digits; i++) {
      const candidate = [`term ${String(i)}`];
      if (/\d{7,}/.test(plainHex(candidate))) digits = candidate;
    }
    expect(digits).toBeDefined();
    const meta = keywordAuditDiff([], digits!);
    expect(scrubAuditMeta(meta)).toEqual(meta);
    expect(meta.toSha256.replaceAll(":", "")).toBe(plainHex(digits!));
  });

  it("[P4-09] added > 200 → 200 + truncated; counts and removed are exact", () => {
    const from = ["alpha", "beta"];
    const to = ["beta", ...Array.from({ length: 250 }, (_, i) => `new term ${String(i)}`)];
    const diff = keywordAuditDiff(from, to);
    expect(diff.added).toHaveLength(AUDIT_DIFF_MAX);
    expect(diff.removed).toEqual(["alpha"]);
    expect(diff).toMatchObject({ truncated: true, fromCount: 2, toCount: 251 });
    expect(keywordAuditDiff(from, ["alpha", "gamma"])).toMatchObject({
      added: ["gamma"],
      removed: ["beta"],
      truncated: false,
    });
  });
});

describe("[P4-09] content settings editor: chips (MUST 6)", () => {
  const CUSTOM: ReviewChip[] = [
    { id: "friendly-staff", label: "Friendly staff" },
    { id: "fast-service", label: "Fast service" },
    { id: "too-noisy", label: "Too noisy", retired: true },
  ];

  it("[P4-09] remove retires, relabel retires + mints, ids never reused, ≤ 20 active / ≤ 200 total", () => {
    const merged = mergeChips(CUSTOM, [
      { id: "friendly-staff", label: "Lovely staff" },
      { label: "Too noisy" },
    ]);
    const stored = CONTENT_SETTING_SCHEMAS.review_chips.parse(merged);
    expect(stored).toEqual([
      { id: "lovely-staff", label: "Lovely staff" },
      { id: "too-noisy-2", label: "Too noisy" },
      { id: "friendly-staff", label: "Friendly staff", retired: true },
      { id: "fast-service", label: "Fast service", retired: true },
      { id: "too-noisy", label: "Too noisy", retired: true },
    ]);

    // The editor's list: 1–20 active chips, nothing else (no ids it may not set, no rating field).
    const chips = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ label: `Chip ${"x".repeat(i + 1)}` }));
    expect(CONTENT_SETTING_INPUTS.review_chips.safeParse(chips(CHIPS_ACTIVE_MAX)).success).toBe(
      true,
    );
    expect(CONTENT_SETTING_INPUTS.review_chips.safeParse(chips(CHIPS_ACTIVE_MAX + 1)).success).toBe(
      false,
    );
    expect(CONTENT_SETTING_INPUTS.review_chips.safeParse([]).success).toBe(false);
    expect(
      CONTENT_SETTING_INPUTS.review_chips.safeParse([{ label: "Kind", minStars: 4 }]).success,
    ).toBe(false);

    // Retired chips count towards the 200 labelled entries; a merge past it keeps the oldest retired as a
    // reserved id, so the stored schema still takes it (P4-C close L1). A list past either cap is refused.
    const full: ReviewChip[] = Array.from({ length: CHIPS_TOTAL_MAX - 1 }, (_, i) => ({
      id: `old-${String(i)}`,
      label: `Old ${String(i)}`,
      retired: true,
    }));
    const active: ReviewChip[] = [{ id: "kind", label: "Kind" }, ...full];
    expect(CONTENT_SETTING_SCHEMAS.review_chips.safeParse(active).success).toBe(true);
    const past = mergeChips(active, [{ label: "Warm" }]);
    expect(CONTENT_SETTING_SCHEMAS.review_chips.safeParse(past).success).toBe(true);
    expect(past.filter((c) => "label" in c)).toHaveLength(CHIPS_TOTAL_MAX);
    expect(past.at(-1)).toEqual({ id: "old-198", retired: true });
    expect(
      CONTENT_SETTING_SCHEMAS.review_chips.safeParse([
        ...active,
        { id: "spare", label: "Spare", retired: true },
      ]).success,
    ).toBe(false);
    const reserved = Array.from({ length: CHIPS_RESERVED_MAX + 1 }, (_, i) => ({
      id: `gone-${String(i)}`,
      retired: true as const,
    }));
    expect(
      CONTENT_SETTING_SCHEMAS.review_chips.safeParse([{ id: "kind", label: "Kind" }, ...reserved])
        .success,
    ).toBe(false);
    expect(
      CONTENT_SETTING_SCHEMAS.review_chips.safeParse([
        { id: "kind", label: "Kind" },
        ...reserved.slice(1),
      ]).success,
    ).toBe(true);
    // A reserved entry is id-only: it can't be active or carry anything else.
    expect(
      CONTENT_SETTING_SCHEMAS.review_chips.safeParse([
        { id: "kind", label: "Kind" },
        { id: "bare" },
      ]).success,
    ).toBe(false);
  });
});

describe("[P4-09] content settings cache: the race bound (decision 6)", () => {
  it("[P4-09] a read that loaded before a save's bump writes back at most one TTL (60 s) of the old value", async () => {
    const calls: unknown[][] = [];
    let bumped = false;
    const redis = {
      get: () => Promise.resolve(null),
      set: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve("OK");
      },
    } as unknown as Redis;
    const value = await cached(
      "cs:review_chips",
      CONTENT_SETTING_TTL_S,
      () => {
        // The save commits and bumps while this reader is loading the old value.
        bumped = true;
        return Promise.resolve("old");
      },
      redis,
    );
    expect(bumped).toBe(true);
    expect(value).toBe("old");
    expect(calls).toEqual([[expect.stringContaining("cs:review_chips"), '"old"', "EX", 60]]);
    expect(CONTENT_SETTING_TTL_S).toBe(60);
  });
});
