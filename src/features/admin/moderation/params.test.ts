import { describe, expect, it } from "vitest";
import { encodeCursor } from "@/lib/page-cursor";
import { parseModerationParams } from "./params";

describe("admin moderation URL parameters (P4-04 plan §4.2)", () => {
  it("[P4-04] defaults: the open queue, every kind, first page", () => {
    expect(parseModerationParams({})).toEqual({
      tab: "queue",
      kind: null,
      status: "open",
      breached: false,
      before: null,
      q: undefined,
    });
  });

  it("[P4-04] known values parse; anything else is the default, never an error", () => {
    const before = encodeCursor({
      at: "2026-12-12 09:14:05.123456+00",
      id: "0b8f7a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
    });
    expect(
      parseModerationParams({ tab: "appeals", kind: "seller", sla: "breached", before }),
    ).toMatchObject({
      tab: "appeals",
      kind: "seller",
      breached: true,
      before: { id: "0b8f7a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b" },
    });
    expect(
      parseModerationParams({ tab: "nope", kind: "users", status: "all", before: "%%%" }),
    ).toMatchObject({ tab: "queue", kind: null, status: "open", before: null });
    expect(parseModerationParams({ kind: ["offer", "listing"] }).kind).toBe("offer");
  });

  it("[P4-04] decided items are never 'past the review time'", () => {
    expect(parseModerationParams({ status: "decided", sla: "breached" })).toMatchObject({
      status: "decided",
      breached: false,
    });
  });
});
