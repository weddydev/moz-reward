import { describe, expect, it } from "vitest";
import { BATCH_STATUS_MAX_IDS } from "@/lib/nfc-tag";
import {
  anyFinished,
  BATCH_POLL_FOR_MS,
  BATCH_POLL_MAX_IDS,
  batchProgress,
  batchShopsLine,
  pluralTags,
  pollIds,
  shouldPoll,
} from "./view";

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

describe("[P2-16] the batches' status poll", () => {
  const batch = (id: string, ready: boolean, canRegenerate = false) => ({
    id,
    ready,
    failed: false,
    canRegenerate,
  });

  it("[P2-16] polls only the generating batches, newest first, at most the status read's 20", () => {
    expect(BATCH_POLL_MAX_IDS).toBe(BATCH_STATUS_MAX_IDS);
    expect(pollIds([batch("a", false), batch("b", true), batch("c", false)])).toEqual(["a", "c"]);
    expect(pollIds([batch("a", true)])).toEqual([]);
    // A stuck batch (offering Regenerate) isn't polled; once regenerated it is again.
    expect(pollIds([batch("a", false, true), batch("c", false)])).toEqual(["c"]);
    const many = Array.from({ length: 25 }, (_, i) => batch(`b${String(i)}`, false));
    expect(pollIds(many)).toEqual(many.slice(0, 20).map((b) => b.id));
  });

  it("[P2-16] stops when nothing is generating, or after 10 minutes", () => {
    expect(BATCH_POLL_FOR_MS).toBe(10 * 60_000);
    expect(shouldPoll(["a"], 0)).toBe(true);
    expect(shouldPoll(["a"], BATCH_POLL_FOR_MS - 1)).toBe(true);
    expect(shouldPoll(["a"], BATCH_POLL_FOR_MS)).toBe(false);
    expect(shouldPoll([], 0)).toBe(false);
  });

  it("[P2-16] refreshes the page once a polled batch is ready or gone, not while all still generate", () => {
    const generating = { status: "generating" as const };
    expect(
      anyFinished(
        ["a", "b"],
        [
          { id: "a", ...generating },
          { id: "b", ...generating },
        ],
      ),
    ).toBe(false);
    expect(
      anyFinished(
        ["a", "b"],
        [
          { id: "a", ...generating },
          { id: "b", status: "ready" },
        ],
      ),
    ).toBe(true);
    expect(anyFinished(["a", "b"], [{ id: "a", ...generating }])).toBe(true);
    expect(anyFinished(["A"], [{ id: "a", ...generating }])).toBe(false);
    // fix-qa-1212: a batch whose job failed for good refreshes the page too (it then offers Regenerate).
    expect(anyFinished(["a"], [{ id: "a", status: "failed" }])).toBe(true);
  });
});
