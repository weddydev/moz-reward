import { describe, expect, it } from "vitest";
import { calculateAward } from "./engine";
import {
  activeWindowAt,
  asHappyHourPercent,
  canonicalHappyHours,
  HAPPY_HOUR_MESSAGES,
  HAPPY_HOUR_CLOCKS,
  type HappyHourClock,
  type HappyHours,
  happyHoursFromStored,
  happyHoursToStored,
  type HappyHourWindow,
  type Weekday,
  WEEKDAY_NAMES,
  WEEKDAYS,
  happyHourAt,
  happyHourMultipliers,
  happyHourProblems,
  happyHourStatus,
  minutesOf,
  multiplierLabel,
  NO_HAPPY_HOURS,
  nextChangeAt,
  nextWindowAfter,
  sameHappyHours,
  type StoredHappyHours,
  timeLabel,
  weekdayOf,
  windowLabel,
  windowSpan,
} from "./happy-hour";
import { describeHappyHourChange, suggestNewWindow, toShopClock } from "./happy-hour-edit";
import { type ProgrammeVersion, TEMPLATES } from "./programme";
import {
  oldActiveWindowAt,
  oldCanonicalHappyHours,
  oldSweepTakes,
} from "../../../tests/support/happy-hour-old-reader";
import { pence } from "../brand";
import { shopWall } from "../time";

const win = (
  day: HappyHourWindow["day"],
  start: string,
  end: string,
  percent: 150 | 200 | 300 = 200,
) => ({ day, start, end, percent });
const hh = (windows: HappyHourWindow[], extra: Partial<HappyHours> = {}): HappyHours => ({
  ...NO_HAPPY_HOURS,
  windows,
  ...extra,
});

// 2026-12-04 is a Friday (GMT). 2027-03-28 is the spring change day (Sunday), 2026-10-25 the autumn one (Sunday).
const FRI = 5;
const at = (iso: string): Date => new Date(iso);

let seq = 0;
function version(n: number, activeFrom: Date, happyHours?: HappyHours): ProgrammeVersion {
  seq += 1;
  return {
    ...TEMPLATES.cafe.rules,
    id: `v-${String(seq)}`,
    version: n,
    activeFrom,
    rewardsFrom: activeFrom,
    createdAt: activeFrom,
    ...(happyHours ? { happyHours } : {}),
  };
}

describe("[P3-09] happy hour times and labels", () => {
  it("[P3-09] parses HH:MM from 00:00 to 23:59 and refuses anything else", () => {
    expect(minutesOf("00:00")).toBe(0);
    expect(minutesOf("23:59")).toBe(1439);
    expect(minutesOf("15:30")).toBe(930);
    for (const bad of ["24:00", "7:00", "12:60", "", "12:00:00", "aa:bb"])
      expect(minutesOf(bad)).toBeNull();
  });

  it("[P3-09] labels times, multipliers and windows in UK copy", () => {
    expect(timeLabel("17:00")).toBe("5pm");
    expect(timeLabel("15:30")).toBe("3:30pm");
    expect(timeLabel("00:00")).toBe("12am");
    expect(timeLabel("12:00")).toBe("12pm");
    expect(multiplierLabel(150)).toBe("1.5×");
    expect(multiplierLabel(200)).toBe("2×");
    expect(multiplierLabel(300)).toBe("3×");
    expect(windowLabel(win(FRI, "15:00", "17:00"))).toBe("Fri 3pm–5pm · 2×");
  });

  it("[P3-09] weekdays are ISO (Monday 1, Sunday 7)", () => {
    expect(weekdayOf("2026-12-07")).toBe(1);
    expect(weekdayOf("2026-12-04")).toBe(5);
    expect(weekdayOf("2026-12-06")).toBe(7);
  });
});

describe("[P3-14] happy hour percent from storage", () => {
  it("[P3-14] narrows 150, 200 and 300 and throws on any other stored number", () => {
    for (const p of [150, 200, 300]) expect(asHappyHourPercent(p)).toBe(p);
    for (const bad of [0, 100, 250, 301, -200, 200.5, Number.NaN])
      expect(() => asHappyHourPercent(bad)).toThrow(/happy hour percent/);
  });
});

describe("[P3-14] Add a window suggests a row that is valid as added", () => {
  const w = (day: Weekday, start: string, end: string): HappyHourWindow => ({
    day,
    start,
    end,
    percent: 200,
  });

  it("[P3-14] takes the first weekday without a window, 15:00–17:00 at 2×", () => {
    expect(suggestNewWindow([])).toEqual(w(1, "15:00", "17:00"));
    expect(suggestNewWindow([w(1, "15:00", "17:00"), w(2, "09:00", "10:00")])).toEqual(
      w(3, "15:00", "17:00"),
    );
  });

  it("[P3-14] with a window on every weekday, picks a free 2-hour slot instead of an overlap (QA Q11)", () => {
    const week = WEEKDAYS.map((d) => w(d, "15:00", "17:00"));
    const next = suggestNewWindow(week);
    expect(next).not.toBeNull();
    expect(happyHourProblems([...week, next!])).toEqual([]);
  });

  it("[P3-14] skips full days and returns null only when no day can take another window", () => {
    const full = (d: Weekday): HappyHourWindow[] => [
      w(d, "08:00", "10:00"),
      w(d, "12:00", "14:00"),
      w(d, "16:00", "18:00"),
    ];
    const allButSunday = WEEKDAYS.filter((d) => d !== 7).flatMap(full);
    const next = suggestNewWindow(allButSunday);
    expect(next?.day).toBe(7);
    expect(suggestNewWindow(WEEKDAYS.flatMap(full))).toBeNull();
  });

  it("[P3-14] a day whose free time is all short gets a window that fits a gap", () => {
    const busy = [w(1, "00:00", "14:00"), w(1, "14:30", "23:59")];
    const others = WEEKDAYS.filter((d) => d !== 1).flatMap((d) => [
      w(d, "00:00", "12:00"),
      w(d, "12:00", "23:59"),
    ]);
    const next = suggestNewWindow([...busy, ...others]);
    expect(next).not.toBeNull();
    expect(happyHourProblems([...busy, ...others, next!])).toEqual([]);
    // Exactly the one free stretch, Monday 14:00–14:30 (the other days have none).
    expect(next).toEqual(w(1, "14:00", "14:30"));
  });

  // Every other weekday is full (3 windows), so Monday's free time decides (P3-14 step G: exact rows).
  const fullElsewhere = WEEKDAYS.filter((d) => d !== 1).flatMap((d) => [
    w(d, "08:00", "10:00"),
    w(d, "12:00", "14:00"),
    w(d, "16:00", "18:00"),
  ]);

  it("[P3-14] when 15:00–17:00 is taken everywhere, the first free 2 hours of the first day with room", () => {
    expect(suggestNewWindow(WEEKDAYS.map((d) => w(d, "15:00", "17:00")))).toEqual(
      w(1, "00:00", "02:00"),
    );
    // A free stretch that starts off the hour keeps its minutes, zero-padded.
    expect(
      suggestNewWindow([w(1, "00:00", "09:05"), w(1, "15:00", "17:00"), ...fullElsewhere]),
    ).toEqual(w(1, "09:05", "11:05"));
  });

  it("[P3-14] with no 2 free hours, the longest free stretch; the first of two equal ones", () => {
    // Free: 00:00–00:10, 01:00–01:30, 23:00–23:59 → the last, the longest.
    expect(
      suggestNewWindow([w(1, "00:10", "01:00"), w(1, "01:30", "23:00"), ...fullElsewhere]),
    ).toEqual(w(1, "23:00", "23:59"));
    // Free: 00:00–00:30 and 01:00–01:30, the same length → the first.
    expect(
      suggestNewWindow([w(1, "00:30", "01:00"), w(1, "01:30", "23:59"), ...fullElsewhere]),
    ).toEqual(w(1, "00:00", "00:30"));
  });

  it("[P3-14] windows in any order, and a row still being typed, read the same", () => {
    // Listed late-first: still 14:00–14:30 is the only gap.
    const busy = [w(1, "14:30", "23:59"), w(1, "00:00", "14:00")];
    const twoFull = WEEKDAYS.filter((d) => d !== 1).flatMap((d) => [
      w(d, "00:00", "12:00"),
      w(d, "12:00", "23:59"),
    ]);
    expect(suggestNewWindow([...busy, ...twoFull])).toEqual(w(1, "14:00", "14:30"));
    // A half-typed row (no end yet) takes no time: Monday keeps 15:00–17:00 free.
    expect(suggestNewWindow([w(1, "09:00", ""), ...fullElsewhere])).toEqual(w(1, "15:00", "17:00"));
  });
});

describe("[P3-09] window validation", () => {
  it("[P3-09] refuses an end at or before the start (a window across midnight too)", () => {
    expect(happyHourProblems([win(FRI, "17:00", "15:00")])).toEqual([
      { index: 0, field: "end", message: HAPPY_HOUR_MESSAGES.endBeforeStart },
    ]);
    expect(happyHourProblems([win(FRI, "15:00", "15:00")])[0]?.field).toBe("end");
    expect(happyHourProblems([win(FRI, "22:00", "02:00")])[0]?.message).toBe(
      HAPPY_HOUR_MESSAGES.endBeforeStart,
    );
  });

  it("[P3-09] refuses bad times", () => {
    const p = happyHourProblems([win(FRI, "25:00", "1:00")]);
    expect(p.map((x) => x.field)).toEqual(["start", "end"]);
  });

  it("[P3-09] refuses overlapping windows on one day but allows touching ends and other days", () => {
    expect(happyHourProblems([win(FRI, "15:00", "17:00"), win(FRI, "17:00", "18:00")])).toEqual([]);
    expect(happyHourProblems([win(FRI, "15:00", "17:00"), win(6, "15:00", "17:00")])).toEqual([]);
    const p = happyHourProblems([win(FRI, "15:00", "17:00"), win(FRI, "16:59", "18:00")]);
    expect(p).toEqual([
      {
        index: 1,
        field: "start",
        message: HAPPY_HOUR_MESSAGES.overlap(win(FRI, "15:00", "17:00")),
      },
    ]);
    // One window inside another is an overlap too.
    expect(
      happyHourProblems([win(FRI, "12:00", "18:00"), win(FRI, "13:00", "14:00")]),
    ).toHaveLength(1);
  });

  it("[P3-09] allows at most 3 windows a day", () => {
    const four = [
      win(FRI, "08:00", "09:00"),
      win(FRI, "10:00", "11:00"),
      win(FRI, "12:00", "13:00"),
      win(FRI, "14:00", "15:00"),
    ];
    expect(happyHourProblems(four.slice(0, 3))).toEqual([]);
    expect(happyHourProblems(four)).toEqual([
      { index: 3, field: "day", message: HAPPY_HOUR_MESSAGES.perDay },
    ]);
  });

  it("[P3-09] compares windows in any order", () => {
    const a = hh([win(6, "10:00", "11:00"), win(FRI, "15:00", "17:00")]);
    const b = hh([win(FRI, "15:00", "17:00"), win(6, "10:00", "11:00")]);
    expect(sameHappyHours(a, b)).toBe(true);
    expect(canonicalHappyHours(a).windows[0]?.day).toBe(FRI);
    expect(sameHappyHours(a, { ...b, paused: true })).toBe(false);
  });
});

describe("[P3-09] which window is running", () => {
  const friday = hh([win(FRI, "15:00", "17:00")]);

  it("[P3-09] start inclusive, end exclusive, on its weekday only", () => {
    expect(activeWindowAt(friday, at("2026-12-04T14:59:59Z"))).toBeNull();
    expect(activeWindowAt(friday, at("2026-12-04T15:00:00Z"))?.percent).toBe(200);
    expect(activeWindowAt(friday, at("2026-12-04T16:59:59Z"))?.percent).toBe(200);
    expect(activeWindowAt(friday, at("2026-12-04T17:00:00Z"))).toBeNull();
    expect(activeWindowAt(friday, at("2026-12-05T16:00:00Z"))).toBeNull(); // Saturday
  });

  it("[P3-09] uses London time in summer (BST)", () => {
    // 2026-07-03 is a Friday; 15:00 BST = 14:00 UTC.
    expect(activeWindowAt(friday, at("2026-07-03T13:59:59Z"))).toBeNull();
    expect(activeWindowAt(friday, at("2026-07-03T14:00:00Z"))).not.toBeNull();
    expect(activeWindowAt(friday, at("2026-07-03T16:00:00Z"))).toBeNull();
  });

  it("[P3-09] a paused programme or none has no window", () => {
    expect(activeWindowAt({ ...friday, paused: true }, at("2026-12-04T16:00:00Z"))).toBeNull();
    expect(activeWindowAt(undefined, at("2026-12-04T16:00:00Z"))).toBeNull();
  });

  it("[P3-09] midnight edges: 23:59:59 and 00:00:00 belong to their own days", () => {
    const late = hh([win(FRI, "23:00", "23:59"), win(6, "00:00", "01:00")]);
    expect(activeWindowAt(late, at("2026-12-04T23:58:59Z"))?.day).toBe(FRI);
    expect(activeWindowAt(late, at("2026-12-04T23:59:59Z"))).toBeNull(); // the end minute is outside
    expect(activeWindowAt(late, at("2026-12-05T00:00:00Z"))?.day).toBe(6);
  });

  it("[P3-09] March change day: a 01:00–03:00 window lasts one hour", () => {
    const sunday = hh([win(7, "01:00", "03:00")]);
    const span = windowSpan("2027-03-28", sunday.windows[0] as HappyHourWindow);
    expect(span.endsAt.getTime() - span.startsAt.getTime()).toBe(60 * 60 * 1000);
    expect(activeWindowAt(sunday, at("2027-03-28T00:59:59Z"))).toBeNull(); // 00:59 GMT
    expect(activeWindowAt(sunday, at("2027-03-28T01:00:00Z"))).not.toBeNull(); // 02:00 BST
    expect(activeWindowAt(sunday, at("2027-03-28T01:59:59Z"))).not.toBeNull();
    expect(activeWindowAt(sunday, at("2027-03-28T02:00:00Z"))).toBeNull(); // 03:00 BST
  });

  it("[P3-09] October change day: a 01:00–02:00 window applies to both repeated hours", () => {
    const sunday = hh([win(7, "01:00", "02:00")]);
    const span = windowSpan("2026-10-25", sunday.windows[0] as HappyHourWindow);
    expect(span.endsAt.getTime() - span.startsAt.getTime()).toBe(2 * 60 * 60 * 1000);
    expect(activeWindowAt(sunday, at("2026-10-24T23:59:59Z"))).toBeNull(); // 00:59 BST
    expect(activeWindowAt(sunday, at("2026-10-25T00:00:00Z"))).not.toBeNull(); // 01:00 BST
    expect(activeWindowAt(sunday, at("2026-10-25T01:30:00Z"))).not.toBeNull(); // 01:30 GMT, the repeat
    expect(activeWindowAt(sunday, at("2026-10-25T02:00:00Z"))).toBeNull(); // 02:00 GMT
  });

  it("[P3-09] the next change is the next start or end, through the week", () => {
    expect(nextChangeAt(friday, at("2026-12-04T10:00:00Z"))?.toISOString()).toBe(
      "2026-12-04T15:00:00.000Z",
    );
    expect(nextChangeAt(friday, at("2026-12-04T15:00:00Z"))?.toISOString()).toBe(
      "2026-12-04T17:00:00.000Z",
    );
    expect(nextChangeAt(friday, at("2026-12-04T17:00:00Z"))?.toISOString()).toBe(
      "2026-12-11T15:00:00.000Z",
    );
    expect(nextChangeAt({ ...friday, paused: true }, at("2026-12-04T10:00:00Z"))).toBeNull();
    expect(nextChangeAt(NO_HAPPY_HOURS, at("2026-12-04T10:00:00Z"))).toBeNull();
  });
});

describe("[P3-09] the multiplier a request gets", () => {
  const friday = hh([win(FRI, "15:00", "17:00")]);
  const v1 = version(1, at("2026-11-01T00:00:00Z"), friday);

  it("[P3-09] judged at requestedAt: 16:59 gets it, 17:00:00 doesn't", () => {
    expect(happyHourMultipliers([v1], at("2026-12-04T16:59:00Z"))).toEqual([
      { source: "happy_hour", percent: 200 },
    ]);
    expect(happyHourMultipliers([v1], at("2026-12-04T17:00:00Z"))).toEqual([]);
  });

  it("[P3-09] a pause or edit saved after the request doesn't change its multiplier", () => {
    const paused = version(2, at("2026-12-04T16:59:30Z"), { ...friday, paused: true });
    const edited = version(3, at("2026-12-04T16:59:40Z"), hh([win(FRI, "15:00", "17:00", 300)]));
    expect(happyHourAt([v1, paused, edited], at("2026-12-04T16:59:00Z"))?.percent).toBe(200);
    // After the pause, nothing; after the edit, the new multiplier.
    expect(happyHourAt([v1, paused], at("2026-12-04T16:59:35Z"))).toBeNull();
    expect(happyHourAt([v1, paused, edited], at("2026-12-04T16:59:45Z"))?.percent).toBe(300);
  });

  it("[P3-09] a version change mid-window applies from its own time", () => {
    const v2 = version(2, at("2026-12-04T16:00:00Z"), hh([win(FRI, "15:00", "17:00", 150)]));
    expect(happyHourAt([v1, v2], at("2026-12-04T15:30:00Z"))?.percent).toBe(200);
    expect(happyHourAt([v1, v2], at("2026-12-04T16:30:00Z"))?.percent).toBe(150);
  });

  it("[P3-09] a version without happy hours (older rows, fixtures) has none", () => {
    expect(
      happyHourMultipliers([version(1, at("2026-11-01T00:00:00Z"))], at("2026-12-04T16:00:00Z")),
    ).toEqual([]);
  });

  it("[P3-09] combines with other multipliers by the engine's rule, rounded down once", () => {
    const v = version(1, at("2026-11-01T00:00:00Z"), hh([win(FRI, "15:00", "17:00", 150)]));
    const perPound = { ...v, earnMode: "per_pound" as const, earnRate: 7 };
    const requestedAt = at("2026-12-04T16:00:00Z");
    const award = calculateAward({
      versions: [perPound],
      amountPence: pence(1_050), // base floor(1050 × 7 / 100) = 73
      requestedAt,
      multipliers: [
        ...happyHourMultipliers([perPound], requestedAt),
        { source: "promo", percent: 150 },
      ],
      streak: { weeks: 0, lastWeekStart: null },
    });
    // 1050 × 7 × 1.5 × 1.5 / 100 = 165.375 → 165 (stacked, then rounded once), not 73 → 109 → 163.
    expect(award.earned).toBe(165);
    expect(award.multipliers.map((m) => m.source)).toEqual(["happy_hour", "promo"]);
  });
});

describe("[P3-09] version history line", () => {
  it("[P3-09] says what changed, or nothing", () => {
    const a = hh([win(FRI, "15:00", "17:00")]);
    expect(describeHappyHourChange(a, a)).toBeNull();
    expect(describeHappyHourChange(undefined, NO_HAPPY_HOURS)).toBeNull();
    expect(describeHappyHourChange(undefined, a)).toBe("Happy hour: none → Fri 3pm–5pm · 2×");
    expect(describeHappyHourChange(a, { ...a, paused: true })).toBe("Happy hour paused");
    expect(describeHappyHourChange(a, { ...a, notify: true })).toBe("Happy hour start notice on");
  });
});

describe("[P3-09] Overview status line", () => {
  const friday = hh([win(FRI, "15:00", "17:00"), win(1, "12:00", "13:00", 150)]);

  it("[P3-09] on now, next window, paused or none", () => {
    expect(happyHourStatus(friday, at("2026-12-04T16:00:00Z"))).toEqual({
      kind: "on",
      text: "2× gold until 17:00",
    });
    // After Friday's window the next is Monday's.
    expect(happyHourStatus(friday, at("2026-12-04T17:00:00Z"))).toEqual({
      kind: "next",
      text: "Mon 12:00–13:00 · 1.5×",
    });
    expect(happyHourStatus({ ...friday, paused: true }, at("2026-12-04T16:00:00Z"))).toEqual({
      kind: "paused",
    });
    expect(happyHourStatus(NO_HAPPY_HOURS, at("2026-12-04T16:00:00Z"))).toEqual({ kind: "none" });
    expect(happyHourStatus(null, at("2026-12-04T16:00:00Z"))).toEqual({ kind: "none" });
  });
});

describe("[P3-14] next change and next window with several windows (step G: mutation survivors)", () => {
  const MON = 1;
  // Listed late-first, so "the earliest" can't be "the first listed".
  const monday = hh([win(MON, "18:00", "19:00"), win(MON, "12:00", "13:00", 150)]);

  it("[P3-14] the next change is the earliest edge after now, whichever order the windows are in", () => {
    expect(nextChangeAt(monday, at("2026-12-07T09:00:00Z"))?.toISOString()).toBe(
      "2026-12-07T12:00:00.000Z",
    );
    expect(nextChangeAt(monday, at("2026-12-07T13:30:00Z"))?.toISOString()).toBe(
      "2026-12-07T18:00:00.000Z",
    );
    // A half-typed window is skipped, not read as midnight.
    const typing = hh([win(MON, "", "13:00"), win(MON, "18:00", "19:00")]);
    expect(nextChangeAt(typing, at("2026-12-07T09:00:00Z"))?.toISOString()).toBe(
      "2026-12-07T18:00:00.000Z",
    );
  });

  it("[P3-14] the next window starts strictly after now, is the earliest, and is found up to a week on", () => {
    expect(nextWindowAfter(monday, at("2026-12-07T09:00:00Z"))).toMatchObject({
      start: "12:00",
      percent: 150,
      startsAt: new Date("2026-12-07T12:00:00Z"),
    });
    // At 12:00 exactly that window is on: the next one is 18:00.
    expect(nextWindowAfter(monday, at("2026-12-07T12:00:00Z"))?.startsAt).toEqual(
      new Date("2026-12-07T18:00:00Z"),
    );
    // After Monday's last: next Monday, 6 days on.
    expect(nextWindowAfter(monday, at("2026-12-08T09:00:00Z"))?.startsAt).toEqual(
      new Date("2026-12-14T12:00:00Z"),
    );
    const typing = hh([win(MON, "", "13:00"), win(MON, "18:00", "19:00")]);
    expect(nextWindowAfter(typing, at("2026-12-07T09:00:00Z"))?.start).toBe("18:00");
    expect(nextWindowAfter({ ...monday, paused: true }, at("2026-12-07T09:00:00Z"))).toBeNull();
    expect(nextWindowAfter(NO_HAPPY_HOURS, at("2026-12-07T09:00:00Z"))).toBeNull();
  });

  it("[P3-14] a paused setting with no windows reads as none, not paused", () => {
    expect(happyHourStatus(hh([], { paused: true }), at("2026-12-07T09:00:00Z"))).toEqual({
      kind: "none",
    });
  });
});

describe("[P3-14] day names, the October overlap and no version (step G: static survivors)", () => {
  it("[P3-14] names every weekday, Monday first (the editor's day choice and remove labels)", () => {
    expect(WEEKDAYS.map((d) => WEEKDAY_NAMES[d])).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);
  });

  it("[P3-14] two windows that overlap in the October repeat: the earlier start wins, whatever the order", () => {
    // 25 Oct 2026: 00:30–01:30 ends at the second 01:30 (GMT), 01:30–02:00 starts at the first (BST).
    const sunday = hh([win(7, "01:30", "02:00", 300), win(7, "00:30", "01:30", 150)]);
    expect(activeWindowAt(sunday, at("2026-10-25T01:00:00Z"))).toMatchObject({
      start: "00:30",
      percent: 150,
    });
  });

  it("[P3-14] before any programme version there is no happy hour (null, not a crash)", () => {
    expect(happyHourAt([], at("2026-12-07T12:00:00Z"))).toBeNull();
  });
});

/** [IC-3] Windows on a shop's own clock. 1 Jan 2027 and 2 Jul 2027 are Fridays (GMT, then BST in London). */
const clocked = (
  clock: HappyHourClock,
  windows: HappyHourWindow[],
  extra: Partial<HappyHours> = {},
): HappyHours => hh(windows, { clock, ...extra });
const shopTime = (t: Date, clock: HappyHourClock): string =>
  new Date(shopWall(t.getTime(), clock)).toISOString().slice(11, 16);
const onAt = (h: HappyHours, iso: string): boolean => activeWindowAt(h, at(iso)) !== null;

describe("[IC-3] happy hours on the shop's own clock", () => {
  it.each([
    ["SA", "12:00", "14:00"],
    ["PK", "10:00", "12:00"],
    ["IN", "09:30", "11:30"],
  ] as const)(
    "[IC-3] %s, Friday 15:00–17:00: on from %s to %s UTC, in January and in July alike",
    (clock, from, to) => {
      const h = clocked(clock, [win(FRI, "15:00", "17:00")]);
      for (const date of ["2027-01-01", "2027-07-02"]) {
        const startsAt = at(`${date}T${from}:00Z`);
        const endsAt = at(`${date}T${to}:00Z`);
        expect(activeWindowAt(h, new Date(startsAt.getTime() - 1))).toBeNull();
        expect(activeWindowAt(h, startsAt)).toEqual({
          ...win(FRI, "15:00", "17:00"),
          startsAt,
          endsAt,
        });
        expect(activeWindowAt(h, new Date(endsAt.getTime() - 1))).not.toBeNull();
        expect(activeWindowAt(h, endsAt)).toBeNull();
      }
    },
  );

  it("[IC-3] across midnight at the shop: the day is the shop's, and the minute from 23:59 has none", () => {
    const late = clocked("SA", [win(FRI, "22:00", "23:59"), win(6, "00:00", "02:00", 300)]);
    expect(activeWindowAt(late, at("2027-01-01T19:00:00Z"))?.day).toBe(FRI); // Friday 22:00
    expect(activeWindowAt(late, at("2027-01-01T20:58:59Z"))?.day).toBe(FRI);
    expect(activeWindowAt(late, at("2027-01-01T20:59:00Z"))).toBeNull(); // 23:59
    expect(activeWindowAt(late, at("2027-01-01T21:00:00Z"))?.day).toBe(6); // Saturday 00:00 there, Friday here
    expect(activeWindowAt(late, at("2027-01-01T21:30:00Z"))?.percent).toBe(300);
    expect(activeWindowAt(late, at("2027-01-01T23:00:00Z"))).toBeNull();
    expect(onAt(late, "2027-01-02T21:30:00Z")).toBe(false); // Sunday 00:30 there
  });

  it("[IC-3] across midnight in London: one window at the shop, in summer and in winter", () => {
    // Monday 05:00–06:00 in Kolkata is Sunday 23:30 to Monday 00:30 UTC; London's midnight is inside it in winter.
    const monday = clocked("IN", [win(1, "05:00", "06:00")]);
    for (const [sunday, mon] of [
      ["2027-01-03", "2027-01-04"],
      ["2027-07-04", "2027-07-05"],
    ]) {
      expect(onAt(monday, `${sunday ?? ""}T23:29:59Z`)).toBe(false);
      expect(onAt(monday, `${sunday ?? ""}T23:30:00Z`)).toBe(true);
      expect(onAt(monday, `${mon ?? ""}T00:00:00Z`)).toBe(true);
      expect(onAt(monday, `${mon ?? ""}T00:29:59Z`)).toBe(true);
      expect(onAt(monday, `${mon ?? ""}T00:30:00Z`)).toBe(false);
    }
  });

  it("[IC-3] on London's change days 04:00–05:00 lasts exactly 60 minutes on every fixed clock", () => {
    for (const clock of HAPPY_HOUR_CLOCKS)
      for (const date of ["2027-03-28", "2027-10-31"]) {
        const span = windowSpan(date, win(7, "04:00", "05:00"), clock);
        expect(span.endsAt.getTime() - span.startsAt.getTime()).toBe(60 * 60 * 1000);
        const h = clocked(clock, [win(7, "04:00", "05:00")]);
        expect(activeWindowAt(h, span.startsAt)).not.toBeNull();
        expect(activeWindowAt(h, span.endsAt)).toBeNull();
      }
    expect(windowSpan("2027-03-28", win(7, "04:00", "05:00"), "SA").startsAt).toEqual(
      at("2027-03-28T01:00:00Z"),
    );
  });

  it("[IC-3] the next change, the next window and the Overview's line are on the same clock", () => {
    const h = clocked("SA", [win(6, "00:30", "02:00")]);
    const friday = at("2027-01-01T20:00:00Z"); // Friday in London and Riyadh (23:00)
    expect(nextChangeAt(h, friday)).toEqual(at("2027-01-01T21:30:00Z"));
    expect(nextWindowAfter(h, friday)?.startsAt).toEqual(at("2027-01-01T21:30:00Z"));
    expect(happyHourStatus(h, friday)).toEqual({ kind: "next", text: "Sat 00:30–02:00 · 2×" });
    expect(nextChangeAt(h, at("2027-01-01T22:00:00Z"))).toEqual(at("2027-01-01T23:00:00Z"));
    expect(happyHourStatus(h, at("2027-01-01T22:00:00Z"))).toEqual({
      kind: "on",
      text: "2× gold until 02:00",
    });
    // After it: a week on.
    expect(nextWindowAfter(h, at("2027-01-01T23:00:00Z"))?.startsAt).toEqual(
      at("2027-01-08T21:30:00Z"),
    );
  });

  it("[IC-3] a request keeps the version, and the clock, in force at its requestedAt", () => {
    const london = version(1, at("2026-11-01T00:00:00Z"), hh([win(FRI, "15:00", "17:00")]));
    const savedAt = at("2027-01-01T15:30:00Z");
    const riyadh = version(2, savedAt, clocked("SA", [win(FRI, "15:00", "17:00", 300)]));
    // 15:10 UTC, before the save: London's 15:00–17:00. The same clock time after it: 18:40 in Riyadh, nothing.
    expect(happyHourMultipliers([london, riyadh], at("2027-01-01T15:10:00Z"))).toEqual([
      { source: "happy_hour", percent: 200 },
    ]);
    expect(happyHourMultipliers([london, riyadh], at("2027-01-01T15:40:00Z"))).toEqual([]);
    expect(happyHourAt([london, riyadh], at("2027-01-08T12:00:00Z"))?.percent).toBe(300);
    expect(happyHourAt([london, riyadh], at("2027-01-08T15:10:00Z"))).toBeNull();
  });

  it("[IC-3] a change of clock alone is a change, and the history says so", () => {
    const uk = hh([win(FRI, "15:00", "17:00")]);
    const sa = clocked("SA", uk.windows);
    expect(sameHappyHours(uk, sa)).toBe(false);
    expect(sameHappyHours(sa, clocked("PK", uk.windows))).toBe(false);
    expect(sameHappyHours(sa, { ...sa })).toBe(true);
    expect(describeHappyHourChange(uk, sa)).toBe("Happy hour times are in Saudi Arabia time");
    expect(describeHappyHourChange(sa, uk)).toBe("Happy hour times are in London time");
    expect(describeHappyHourChange(sa, { ...sa, paused: true })).toBe("Happy hour paused");
  });
});

describe("[IC-3] the stored form survives a rollback (security check H1)", () => {
  const FRIDAY = win(FRI, "15:00", "17:00");
  const riyadh = clocked("SA", [FRIDAY], { notify: true });
  /** Every half hour of a week: old code must find no window at any of them. */
  const week = Array.from(
    { length: 7 * 48 },
    (_, i) => new Date(at("2027-01-01T00:00:00Z").getTime() + i * 30 * 60_000),
  );

  it("[IC-3] a clocked window is stored paused, with its clock and its real state; London's stays as it was", () => {
    expect(happyHoursToStored(riyadh)).toEqual({
      paused: true,
      notify: true,
      windows: [FRIDAY],
      clock: "SA",
      on: true,
    });
    expect(happyHoursToStored({ ...riyadh, paused: true })).toMatchObject({
      paused: true,
      on: false,
    });
    // The same text as before IC-3, byte for byte.
    for (const h of [hh([FRIDAY]), hh([FRIDAY], { paused: true, notify: true }), NO_HAPPY_HOURS])
      expect(JSON.stringify(happyHoursToStored(h))).toBe(JSON.stringify(oldCanonicalHappyHours(h)));
  });

  it("[IC-3] the reader gives back what was saved: on, paused, and London without a clock", () => {
    for (const h of [riyadh, { ...riyadh, paused: true }, hh([FRIDAY]), NO_HAPPY_HOURS]) {
      const read = happyHoursFromStored(happyHoursToStored(h));
      expect(read).toEqual(h);
      expect("on" in read).toBe(false);
      expect("clock" in read).toBe(h.clock !== undefined);
      expect(sameHappyHours(read, h)).toBe(true);
    }
  });

  it("[IC-3] a clocked row without its real state, or with a clock this release doesn't know, is paused", () => {
    const row = (extra: object): StoredHappyHours => ({
      paused: true,
      notify: true,
      windows: [FRIDAY],
      ...extra,
    });
    expect(happyHoursFromStored(row({ clock: "SA" })).paused).toBe(true);
    expect(happyHoursFromStored(row({ clock: "SA", paused: false })).paused).toBe(true);
    expect(happyHoursFromStored(row({ clock: "SA", on: "true" })).paused).toBe(true);
    const unknown = happyHoursFromStored(row({ clock: "US", on: true, paused: false }));
    expect(unknown).toEqual({ paused: true, notify: true, windows: [FRIDAY] });
  });

  it("[IC-3] the release before reads a clocked row as paused: no gold, no badge, no notice, on any clock", () => {
    for (const clock of HAPPY_HOUR_CLOCKS) {
      const old = oldCanonicalHappyHours(
        happyHoursToStored(clocked(clock, [FRIDAY], { notify: true })),
      );
      expect(old.paused).toBe(true);
      expect(oldSweepTakes(old)).toBe(false);
      expect(week.filter((t) => oldActiveWindowAt(old, t) !== null)).toEqual([]);
    }
    // The frozen reader does pay a London row, so the line above isn't true by accident.
    const london = oldCanonicalHappyHours(happyHoursToStored(hh([FRIDAY])));
    expect(week.filter((t) => oldActiveWindowAt(london, t) !== null)).toHaveLength(4);
  });

  it("[IC-3] after an old programme save on top, the old and the new release both still pay nothing", () => {
    // The old save carries over what the old reader gave it: the clock is gone, "paused" stays.
    const resaved = oldCanonicalHappyHours(happyHoursToStored(riyadh)) as StoredHappyHours;
    expect(week.filter((t) => oldActiveWindowAt(resaved, t) !== null)).toEqual([]);
    const read = happyHoursFromStored(resaved);
    expect(read).toEqual({ paused: true, notify: true, windows: [FRIDAY] });
    expect(week.filter((t) => activeWindowAt(read, t) !== null)).toEqual([]);
  });
});

describe("[IC-3] London hours changed to the shop's clock (the editor opens with them)", () => {
  const WINTER = at("2027-01-01T12:00:00Z");
  const SUMMER = at("2027-07-02T12:00:00Z");
  const moved = (clock: HappyHourClock, w: HappyHourWindow[], when = WINTER): HappyHourWindow[] =>
    toShopClock(hh(w), clock, when).windows;

  it("[IC-3] by the difference today: 3, 5 and 5½ hours in winter, an hour less in summer", () => {
    const w = [win(FRI, "12:00", "14:00", 150)];
    expect(moved("SA", w)).toEqual([win(FRI, "15:00", "17:00", 150)]);
    expect(moved("PK", w)).toEqual([win(FRI, "17:00", "19:00", 150)]);
    expect(moved("IN", w)).toEqual([win(FRI, "17:30", "19:30", 150)]);
    expect(moved("SA", w, SUMMER)).toEqual([win(FRI, "14:00", "16:00", 150)]);
    expect(moved("IN", w, SUMMER)).toEqual([win(FRI, "16:30", "18:30", 150)]);
  });

  it("[IC-3] keeps the switches and sets the clock; hours already on a shop's clock stay", () => {
    const h = hh([win(FRI, "12:00", "14:00")], { notify: true });
    expect(toShopClock(h, "SA", WINTER)).toEqual({
      paused: false,
      notify: true,
      clock: "SA",
      windows: [win(FRI, "15:00", "17:00")],
    });
    const sa = clocked("SA", [win(FRI, "15:00", "17:00")]);
    expect(toShopClock(sa, "SA", WINTER)).toEqual(sa);
  });

  it("[IC-3] paused hours keep their times: after a rollback they can be the shop's already", () => {
    const h = hh([win(FRI, "20:00", "23:00")], { paused: true });
    expect(toShopClock(h, "SA", WINTER)).toEqual({ ...h, clock: "SA" });
  });

  it("[IC-3] splits a window that crosses the shop's midnight, Sunday into Monday too", () => {
    expect(moved("SA", [win(FRI, "20:00", "23:00")])).toEqual([
      win(FRI, "23:00", "23:59"),
      win(6, "00:00", "02:00"),
    ]);
    expect(moved("SA", [win(7, "20:00", "22:00")])).toEqual([
      win(1, "00:00", "01:00"),
      win(7, "23:00", "23:59"),
    ]);
    // Wholly after the shop's midnight: the next day, in one piece.
    expect(moved("PK", [win(7, "19:00", "20:00")])).toEqual([win(1, "00:00", "01:00")]);
  });

  it("[IC-3] an end exactly at the shop's midnight is 23:59, with no empty second part (L5)", () => {
    expect(moved("SA", [win(FRI, "19:00", "21:00")])).toEqual([win(FRI, "22:00", "23:59")]);
    expect(moved("IN", [win(FRI, "17:00", "18:30")])).toEqual([win(FRI, "22:30", "23:59")]);
  });

  it("[IC-3] a start in the shop's last minute leaves no empty first part", () => {
    expect(moved("SA", [win(FRI, "20:59", "22:00")])).toEqual([win(6, "00:00", "01:00")]);
    expect(moved("SA", [win(FRI, "20:59", "21:00")])).toEqual([]); // only 23:59 itself, which no window covers
  });

  it("[IC-3] a split can pass 3 a day; the same rule as for typed windows says so", () => {
    const four = moved("SA", [
      win(FRI, "20:00", "23:00"),
      win(6, "00:00", "01:00"),
      win(6, "03:00", "04:00"),
      win(6, "06:00", "07:00"),
    ]);
    expect(four.filter((w) => w.day === 6)).toHaveLength(4);
    expect(happyHourProblems(four).map((p) => p.message)).toEqual([HAPPY_HOUR_MESSAGES.perDay]);
  });

  it("[IC-3] runs at the same instants as before, all week, except the shop's 23:59", () => {
    const london = hh([
      win(1, "00:00", "02:00", 150),
      win(3, "17:15", "21:45"),
      win(5, "19:00", "21:00"),
      win(6, "20:59", "23:59", 300),
      win(7, "18:30", "23:30"),
    ]);
    for (const clock of HAPPY_HOUR_CLOCKS)
      for (const when of [WINTER, SUMMER]) {
        const shop = toShopClock(london, clock, when);
        const differ: string[] = [];
        for (let i = 0; i < 7 * 24 * 12; i++) {
          // Every 5 minutes, and the minute before each (the edges: 23:59, 20:59).
          for (const minute of [5 * i, 5 * i + 4]) {
            const t = new Date(when.getTime() + minute * 60_000);
            const a = activeWindowAt(london, t)?.percent ?? null;
            const b = activeWindowAt(shop, t)?.percent ?? null;
            if (a !== b) differ.push(shopTime(t, clock));
          }
        }
        expect(new Set(differ)).toEqual(new Set(["23:59"]));
      }
    // Every 5 minutes of a week, per clock and season: about 1.5 s alone, over the default 5 s under a gate's load (KI-395).
  }, 20_000);
});
