import { describe, expect, it } from "vitest";
import {
  BATCH_STATUS_INPUT,
  BATCH_STATUS_MAX_IDS,
  formatTagId,
  isStuckBatch,
  isTagPublicId,
  newTagPublicId,
  parseShopCodes,
  REGENERATE_AFTER_MIN,
  REGENERATE_BATCH_INPUT,
  TAG_BATCH_INPUT,
  TAG_BATCH_MESSAGES,
  tagIdLabel,
  tagLabel,
  tagUrl,
} from "./nfc-tag";

describe("[P2-14] NFC tag IDs", () => {
  it("accepts exactly 20 lower-case hex characters", () => {
    expect(isTagPublicId("0123456789abcdef0123")).toBe(true);
    expect(isTagPublicId("0123456789ABCDEF0123")).toBe(false);
    expect(isTagPublicId("0123456789abcdef012")).toBe(false);
    expect(isTagPublicId("0123456789abcdef01234")).toBe(false);
    expect(isTagPublicId("0123456789abcdef012g")).toBe(false);
    expect(isTagPublicId("../../0123456789abcd")).toBe(false);
  });

  it("draws fresh 80-bit IDs that are always well formed and never repeat in a large sample", () => {
    const ids = new Set(Array.from({ length: 5000 }, () => newTagPublicId()));
    expect(ids.size).toBe(5000);
    for (const id of ids) expect(isTagPublicId(id)).toBe(true);
  });

  it("groups an ID in fours for reading", () => {
    expect(formatTagId("0123456789abcdef0123")).toBe("0123-4567-89ab-cdef-0123");
  });

  it("names a tag by its hardware UID the way a phone shows it, else by its tag ID", () => {
    expect(tagIdLabel("045D217C0AE754")).toBe("04:5D:21:7C:0A:E7:54");
    expect(tagLabel({ tagUid: "045D217C0AE754", publicId: "0123456789abcdef0123" })).toBe(
      "04:5D:21:7C:0A:E7:54",
    );
    expect(tagLabel({ tagUid: null, publicId: "0123456789abcdef0123" })).toBe(
      "0123-4567-89ab-cdef-0123",
    );
  });

  it("builds the tag URL on the app origin and refuses anything that isn't an ID", () => {
    expect(tagUrl("0123456789abcdef0123", "https://mozrewards.co.uk")).toBe(
      "https://mozrewards.co.uk/t/0123456789abcdef0123",
    );
    expect(() => tagUrl("nope", "https://mozrewards.co.uk")).toThrow(RangeError);
  });
});

describe("[P2-14] batch shop list", () => {
  it("normalises codes, keeps the typed order and splits on commas, spaces and new lines", () => {
    expect(parseShopCodes(" ab2c3d, EF4G5H\nhj6k7m ;").codes).toEqual([
      "AB2C3D",
      "EF4G5H",
      "HJ6K7M",
    ]);
  });

  it("reports duplicates once and malformed entries as typed", () => {
    const list = parseShopCodes("AB2C3D ab2c3d AB2C3D nope 12");
    expect(list.codes).toEqual(["AB2C3D"]);
    expect(list.duplicates).toEqual(["AB2C3D"]);
    expect(list.invalid).toEqual(["nope", "12"]);
  });

  it("is empty for blank input (zero shops is a validation error upstream)", () => {
    expect(parseShopCodes("  \n ,, ")).toEqual({ codes: [], invalid: [], duplicates: [] });
  });
});

describe("[P2-14] new batch input messages (P2-C close QA)", () => {
  const tagsError = (tagsPerShop: unknown): string | undefined => {
    const res = TAG_BATCH_INPUT.safeParse({ shops: "ABC123", tagsPerShop });
    return res.success
      ? undefined
      : res.error.issues.find((i) => i.path[0] === "tagsPerShop")?.message;
  };

  it("[P2-14] too many, too few, fractions and non-numbers get the same plain message", () => {
    for (const bad of [99999, 51, 0, -3, 2.5, "abc", ""]) {
      expect(tagsError(bad), String(bad)).toBe(TAG_BATCH_MESSAGES.tagsPerShop);
    }
    expect(TAG_BATCH_MESSAGES.tagsPerShop).toBe("Enter a whole number of tags from 1 to 50.");
  });

  it("[P2-14] 1 to 50 are accepted, and an over-long shop list says so plainly", () => {
    expect(tagsError(1)).toBeUndefined();
    expect(tagsError("50")).toBeUndefined();
    const long = TAG_BATCH_INPUT.safeParse({ shops: "A".repeat(2001), tagsPerShop: 1 });
    expect(long.success ? undefined : long.error.issues[0]?.message).toBe(
      TAG_BATCH_MESSAGES.shopsTooLong,
    );
  });
});

describe("[P2-16] stuck batches and the status poll input", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const ago = (min: number): Date => new Date(now.getTime() - min * 60_000);

  it("[P2-16] a batch is stuck only while generating and untouched for 10 minutes", () => {
    expect(REGENERATE_AFTER_MIN).toBe(10);
    expect(isStuckBatch({ status: "generating", updatedAt: ago(10) }, now)).toBe(true);
    expect(isStuckBatch({ status: "generating", updatedAt: ago(60) }, now)).toBe(true);
    expect(isStuckBatch({ status: "generating", updatedAt: ago(9.9) }, now)).toBe(false);
    expect(isStuckBatch({ status: "ready", updatedAt: ago(60) }, now)).toBe(false);
  });

  it("[P2-16] Regenerate takes exactly one strict uuid", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(REGENERATE_BATCH_INPUT.safeParse({ batchId: id }).success).toBe(true);
    expect(REGENERATE_BATCH_INPUT.safeParse({ batchId: "not-a-uuid" }).success).toBe(false);
    expect(REGENERATE_BATCH_INPUT.safeParse({ batchId: id, extra: 1 }).success).toBe(false);
  });

  it("[P2-16] the status poll takes 1 to 20 strict uuids, nothing else", () => {
    const id = (n: number): string => `0f8fad5b-d9cb-469f-a165-${String(n).padStart(12, "0")}`;
    const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => id(i));
    expect(BATCH_STATUS_INPUT.safeParse({ ids: ids(1) }).success).toBe(true);
    expect(BATCH_STATUS_INPUT.safeParse({ ids: ids(BATCH_STATUS_MAX_IDS) }).success).toBe(true);
    expect(BATCH_STATUS_INPUT.safeParse({ ids: ids(BATCH_STATUS_MAX_IDS + 1) }).success).toBe(
      false,
    );
    expect(BATCH_STATUS_INPUT.safeParse({ ids: [] }).success).toBe(false);
    expect(BATCH_STATUS_INPUT.safeParse({ ids: ["1 OR 1=1"] }).success).toBe(false);
    expect(BATCH_STATUS_INPUT.safeParse({ ids: ids(1), all: true }).success).toBe(false);
  });
});
