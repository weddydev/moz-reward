import { describe, expect, it } from "vitest";
import {
  inQuietHours,
  nextQuietStart,
  pushTtlSeconds,
  quietHoursEnd,
  TRANSACTIONAL_TTL_S,
} from "./push-schedule";

const at = (iso: string) => new Date(iso);

describe("[P3-07] quiet hours 21:00–08:00 UK time (MUST 11)", () => {
  it.each([
    // Winter (GMT = UTC)
    ["2026-12-07T20:59:59Z", false],
    ["2026-12-07T21:00:00Z", true],
    ["2026-12-08T07:59:59Z", true],
    ["2026-12-08T08:00:00Z", false],
    // Summer (BST = UTC+1)
    ["2026-07-07T19:59:59Z", false],
    ["2026-07-07T20:00:00Z", true],
    ["2026-07-08T06:59:59Z", true],
    ["2026-07-08T07:00:00Z", false],
    // Spring-forward day, 29 Mar 2026: 01:00 GMT → 02:00 BST; that evening is BST
    ["2026-03-29T06:59:59Z", true],
    ["2026-03-29T07:00:00Z", false],
    ["2026-03-29T19:59:59Z", false],
    ["2026-03-29T20:00:00Z", true],
    // Fall-back day, 25 Oct 2026: 02:00 BST → 01:00 GMT; that morning is GMT
    ["2026-10-25T07:59:59Z", true],
    ["2026-10-25T08:00:00Z", false],
    ["2026-10-25T20:59:59Z", false],
    ["2026-10-25T21:00:00Z", true],
  ] as const)("%s → quiet %s", (iso, quiet) => {
    expect(inQuietHours(at(iso))).toBe(quiet);
  });

  it.each([
    ["2026-12-07T22:30:00Z", "2026-12-08T08:00:00.000Z"],
    ["2026-12-08T03:00:00Z", "2026-12-08T08:00:00.000Z"],
    ["2026-12-08T09:00:00Z", "2026-12-09T08:00:00.000Z"],
    // Held across the spring change: 22:30 GMT on the 28th → 08:00 BST on the 29th (07:00 UTC)
    ["2026-03-28T22:30:00Z", "2026-03-29T07:00:00.000Z"],
    // Held across the autumn change: 22:30 BST on the 24th (21:30 UTC) → 08:00 GMT on the 25th
    ["2026-10-24T21:30:00Z", "2026-10-25T08:00:00.000Z"],
  ] as const)("held at %s → released %s", (iso, release) => {
    expect(quietHoursEnd(at(iso)).toISOString()).toBe(release);
  });

  it("the next 21:00 follows the clocks too", () => {
    expect(nextQuietStart(at("2026-03-29T09:00:00Z")).toISOString()).toBe(
      "2026-03-29T20:00:00.000Z",
    );
    expect(nextQuietStart(at("2026-10-25T09:00:00Z")).toISOString()).toBe(
      "2026-10-25T21:00:00.000Z",
    );
    expect(nextQuietStart(at("2026-12-07T21:30:00Z")).toISOString()).toBe(
      "2026-12-08T21:00:00.000Z",
    );
  });
});

describe("[P3-07] TTL per class (MUST 3)", () => {
  it("transactional: 24 h, quiet hours or not", () => {
    for (const iso of ["2026-12-07T12:00:00Z", "2026-12-07T23:00:00Z"])
      expect(pushTtlSeconds({ kind: "transactional", now: at(iso), contentEndsAt: null })).toBe(
        TRANSACTIONAL_TTL_S,
      );
  });

  it("marketing: until the next 21:00 or the content's end, whichever is first", () => {
    const now = at("2026-12-07T08:00:00Z");
    expect(pushTtlSeconds({ kind: "marketing", now, contentEndsAt: null })).toBe(13 * 3_600);
    expect(
      pushTtlSeconds({ kind: "marketing", now, contentEndsAt: at("2026-12-07T10:30:00Z") }),
    ).toBe(2.5 * 3_600);
    expect(
      pushTtlSeconds({ kind: "marketing", now, contentEndsAt: at("2026-12-20T10:30:00Z") }),
    ).toBe(13 * 3_600);
  });

  it("marketing: nothing to send in quiet hours or once the content has ended", () => {
    expect(
      pushTtlSeconds({ kind: "marketing", now: at("2026-12-07T21:00:00Z"), contentEndsAt: null }),
    ).toBe(0);
    expect(
      pushTtlSeconds({
        kind: "marketing",
        now: at("2026-12-07T12:00:00Z"),
        contentEndsAt: at("2026-12-07T11:00:00Z"),
      }),
    ).toBeLessThanOrEqual(0);
  });
});
