import { describe, expect, it } from "vitest";
import { calculateAward } from "./engine";
import {
  activeWindowAt,
  asHappyHourPercent,
  canonicalHappyHours,
  describeHappyHourChange,
  HAPPY_HOUR_MESSAGES,
  type HappyHours,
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
  suggestNewWindow,
  nextChangeAt,
  nextWindowAfter,
  sameHappyHours,
  timeLabel,
  weekdayOf,
  windowLabel,
  windowSpan,
} from "./happy-hour";
import { type ProgrammeVersion, TEMPLATES } from "./programme";
import { pence } from "../brand";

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
