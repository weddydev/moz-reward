import { describe, expect, it } from "vitest";
import {
  FEATURED_LIMITS,
  FEATURED_MESSAGES,
  inWindow,
  peakOverlap,
  SLOT_CREATE_INPUT,
  type SlotWindow,
  slotPhase,
  slotWindowProblem,
} from "./featured-slots";
import { londonInstant } from "./time";

const at = (iso: string): Date => new Date(iso);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const win = (s: string, e: string): SlotWindow => ({ startsAt: at(s), endsAt: at(e) });
/** The instant a London wall clock reads (`2026-03-29T03:00`). */
const london = (wall: string): Date => new Date(londonInstant(Date.parse(`${wall}:00Z`)));

describe("[P3-13] featured slots: peak overlap (max 3 at any instant)", () => {
  const three = [
    win("2027-01-10T10:00:00Z", "2027-01-10T12:00:00Z"),
    win("2027-01-10T10:00:00Z", "2027-01-10T12:00:00Z"),
    win("2027-01-10T10:00:00Z", "2027-01-10T12:00:00Z"),
  ];

  it("a window overlapping three others by one minute meets all three", () => {
    expect(peakOverlap(three, win("2027-01-10T11:59:00Z", "2027-01-10T14:00:00Z"))).toBe(3);
    expect(peakOverlap(three, win("2027-01-10T08:00:00Z", "2027-01-10T10:01:00Z"))).toBe(3);
  });

  it("touching ends share no instant (the end is exclusive)", () => {
    expect(peakOverlap(three, win("2027-01-10T12:00:00Z", "2027-01-10T14:00:00Z"))).toBe(0);
    expect(peakOverlap(three, win("2027-01-10T08:00:00Z", "2027-01-10T10:00:00Z"))).toBe(0);
  });

  it("three slots that never run together leave room all the way", () => {
    const chain = [
      win("2027-01-10T10:00:00Z", "2027-01-10T11:00:00Z"),
      win("2027-01-10T11:00:00Z", "2027-01-10T12:00:00Z"),
      win("2027-01-10T12:00:00Z", "2027-01-10T13:00:00Z"),
    ];
    expect(peakOverlap(chain, win("2027-01-10T09:00:00Z", "2027-01-10T14:00:00Z"))).toBe(1);
  });

  it("counts the peak at a later start inside the window, not only at its start", () => {
    const later = [
      win("2027-01-10T09:00:00Z", "2027-01-10T10:30:00Z"),
      win("2027-01-10T11:00:00Z", "2027-01-10T13:00:00Z"),
      win("2027-01-10T11:30:00Z", "2027-01-10T13:00:00Z"),
      win("2027-01-10T12:00:00Z", "2027-01-10T13:00:00Z"),
    ];
    expect(peakOverlap(later, win("2027-01-10T10:00:00Z", "2027-01-10T12:30:00Z"))).toBe(3);
    expect(peakOverlap(later, win("2027-01-10T10:00:00Z", "2027-01-10T11:45:00Z"))).toBe(2);
  });

  it("no other slots → 0", () => {
    expect(peakOverlap([], win("2027-01-10T10:00:00Z", "2027-01-10T11:00:00Z"))).toBe(0);
  });
});

describe("[P3-13] featured slots: phase and the render-time window check", () => {
  const slot = { ...win("2027-01-10T10:00:00Z", "2027-01-10T12:00:00Z"), cancelledAt: null };

  it("upcoming → running at the start instant → ended at the end instant", () => {
    expect(slotPhase(slot, at("2027-01-10T09:59:59.999Z"))).toBe("upcoming");
    expect(slotPhase(slot, at("2027-01-10T10:00:00Z"))).toBe("running");
    expect(slotPhase(slot, at("2027-01-10T11:59:59.999Z"))).toBe("running");
    expect(slotPhase(slot, at("2027-01-10T12:00:00Z"))).toBe("ended");
  });

  it("a cancelled slot is cancelled whatever the time", () => {
    expect(
      slotPhase({ ...slot, cancelledAt: at("2027-01-01T00:00:00Z") }, at("2027-01-10T11:00:00Z")),
    ).toBe("cancelled");
  });

  it("inWindow takes strings or dates; start inclusive, end exclusive", () => {
    const w = { startsAt: "2027-01-10T10:00:00.000Z", endsAt: "2027-01-10T12:00:00.000Z" };
    expect(inWindow(w, at("2027-01-10T10:00:00Z").getTime())).toBe(true);
    expect(inWindow(w, at("2027-01-10T12:00:00Z").getTime())).toBe(false);
    expect(inWindow(w, at("2027-01-10T09:59:59Z").getTime())).toBe(false);
    expect(inWindow(slot, at("2027-01-10T11:00:00Z").getTime())).toBe(true);
  });
});

describe("[P3-13] featured slots: the window an admin may book", () => {
  const now = at("2027-01-10T09:00:00Z");

  it("a start a moment ago is fine; more than 5 minutes ago is refused", () => {
    expect(slotWindowProblem(win("2027-01-10T08:56:00Z", "2027-01-11T09:00:00Z"), now)).toBeNull();
    expect(slotWindowProblem(win("2027-01-10T08:54:00Z", "2027-01-11T09:00:00Z"), now)).toEqual({
      field: "startsAt",
      message: FEATURED_MESSAGES.startPast,
    });
  });

  it("start up to a year ahead", () => {
    const s = new Date(now.getTime() + FEATURED_LIMITS.maxAheadDays * DAY);
    expect(slotWindowProblem({ startsAt: s, endsAt: new Date(s.getTime() + DAY) }, now)).toBeNull();
    const late = new Date(s.getTime() + MIN);
    expect(
      slotWindowProblem({ startsAt: late, endsAt: new Date(late.getTime() + DAY) }, now)?.message,
    ).toBe(FEATURED_MESSAGES.startTooFar);
  });

  it("end after start, at least an hour, at most 92 days", () => {
    expect(
      slotWindowProblem(win("2027-01-10T10:00:00Z", "2027-01-10T10:00:00Z"), now)?.message,
    ).toBe(FEATURED_MESSAGES.endBeforeStart);
    expect(
      slotWindowProblem(win("2027-01-10T10:00:00Z", "2027-01-10T10:59:00Z"), now)?.message,
    ).toBe(FEATURED_MESSAGES.tooShort);
    expect(slotWindowProblem(win("2027-01-10T10:00:00Z", "2027-01-10T11:00:00Z"), now)).toBeNull();
    const s = at("2027-01-10T10:00:00Z");
    expect(
      slotWindowProblem({ startsAt: s, endsAt: new Date(s.getTime() + 92 * DAY) }, now),
    ).toBeNull();
    expect(
      slotWindowProblem({ startsAt: s, endsAt: new Date(s.getTime() + 92 * DAY + MIN) }, now)
        ?.message,
    ).toBe(FEATURED_MESSAGES.tooLong);
  });

  it("a running slot keeps its start; its end may move but not into the past", () => {
    const started = { startsAt: at("2027-01-09T10:00:00Z") };
    expect(
      slotWindowProblem(win("2027-01-09T10:00:00Z", "2027-01-12T10:00:00Z"), now, { started }),
    ).toBeNull();
    expect(
      slotWindowProblem(win("2027-01-09T11:00:00Z", "2027-01-12T10:00:00Z"), now, { started })
        ?.message,
    ).toBe(FEATURED_MESSAGES.startLocked);
    expect(
      slotWindowProblem(win("2027-01-09T10:00:00Z", "2027-01-10T08:00:00Z"), now, { started })
        ?.message,
    ).toBe(FEATURED_MESSAGES.endPast);
  });

  it("a slot across the spring change (23 h day) is 23 hours from midnight to midnight", () => {
    const w = { startsAt: london("2027-03-28T00:00"), endsAt: london("2027-03-29T00:00") };
    expect(w.endsAt.getTime() - w.startsAt.getTime()).toBe(23 * HOUR);
    expect(slotWindowProblem(w, at("2027-03-01T00:00:00Z"))).toBeNull();
    // A running check at 00:59:59 GMT and at 03:00 BST (the first instant after the gap).
    expect(inWindow(w, london("2027-03-28T00:59").getTime())).toBe(true);
    expect(inWindow(w, london("2027-03-28T23:59").getTime() + 59_999)).toBe(true);
    expect(inWindow(w, london("2027-03-29T00:00").getTime())).toBe(false);
  });

  it("a slot across the autumn change (25 h day) is 25 hours from midnight to midnight", () => {
    const w = { startsAt: london("2026-10-25T00:00"), endsAt: london("2026-10-26T00:00") };
    expect(w.endsAt.getTime() - w.startsAt.getTime()).toBe(25 * HOUR);
    expect(inWindow(w, london("2026-10-25T23:59").getTime() + 59_999)).toBe(true);
    expect(inWindow(w, w.endsAt.getTime())).toBe(false);
    // A slot ending 23:59:59 the day before touches one starting at 00:00:00: no shared instant.
    const before = { startsAt: london("2026-10-24T00:00"), endsAt: w.startsAt };
    expect(peakOverlap([before, before, before], w)).toBe(0);
  });
});

describe("[P3-13] featured slots: the create input", () => {
  const ok = {
    shopCode: " ABC123 ",
    startsAt: "2027-01-10T10:00:00.000Z",
    endsAt: "2027-01-11T10:00:00+00:00",
    requestId: "8d3c1c55-36f5-4a0c-9d8e-3a7c2d1c4b10",
  };

  it("parses instants with an offset and trims the code", () => {
    const r = SLOT_CREATE_INPUT.parse(ok);
    expect(r.shopCode).toBe("ABC123");
    expect(r.endsAt.toISOString()).toBe("2027-01-11T10:00:00.000Z");
  });

  it("refuses a time without an offset, an unknown key and a blank code", () => {
    expect(SLOT_CREATE_INPUT.safeParse({ ...ok, startsAt: "2027-01-10T10:00" }).success).toBe(
      false,
    );
    expect(SLOT_CREATE_INPUT.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(SLOT_CREATE_INPUT.safeParse({ ...ok, shopCode: "  " }).success).toBe(false);
  });
});

describe("[IC-2] featured slots: the message when a country is full", () => {
  it("[IC-2] names the country outside the UK only", () => {
    expect(FEATURED_MESSAGES.full()).toBe(FEATURED_MESSAGES.full("GB"));
    expect(FEATURED_MESSAGES.full("GB")).toBe(
      "Three shops are already featured for part of that time. Pick another time, or cancel a slot first.",
    );
    expect(FEATURED_MESSAGES.full("SA")).toBe(
      "Three shops in Saudi Arabia are already featured for part of that time. Pick another time, or cancel a slot first.",
    );
  });
});
