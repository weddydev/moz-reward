import { describe, expect, it } from "vitest";
import { validateHours } from "@/lib/shop-settings";
import {
  addWindow,
  canAddWindow,
  clock,
  copyDay,
  dayLine,
  FIRST_WINDOW,
  fromWeek,
  isOvernight,
  LATER_WINDOW,
  toWeek,
} from "./hours-model";

describe("[P2-05] hours editor model", () => {
  it("round-trips the server's rows: seven days, sorted windows, an empty day is closed", () => {
    const rows = [
      { weekday: 1, opens: "18:00", closes: "02:00" },
      { weekday: 1, opens: "09:00", closes: "13:00" },
      { weekday: 5, opens: "10:00", closes: "24:00" },
    ];
    const week = toWeek(rows);
    expect(week).toHaveLength(7);
    expect(week[0]?.windows).toEqual([
      { opens: "09:00", closes: "13:00" },
      { opens: "18:00", closes: "02:00" },
    ]);
    expect(week[1]?.windows).toEqual([]);
    // 24:00 from the database becomes midnight (00:00) in the editor; both mean the same to validateHours.
    expect(week[4]?.windows).toEqual([{ opens: "10:00", closes: "00:00" }]);
    const back = fromWeek(week);
    expect(back).toHaveLength(3);
    expect(validateHours(back)).toEqual({ ok: true });
  });

  it("marks a window that closes at or before it opens as overnight", () => {
    expect(isOvernight({ opens: "18:00", closes: "02:00" })).toBe(true);
    expect(isOvernight({ opens: "10:00", closes: "00:00" })).toBe(true);
    expect(isOvernight({ opens: "09:00", closes: "17:00" })).toBe(false);
  });

  it("says times the way customer copy does", () => {
    expect(clock("09:00")).toBe("9am");
    expect(clock("17:30")).toBe("5:30pm");
    expect(clock("12:00")).toBe("noon");
    expect(clock("00:00")).toBe("midnight");
    expect(clock("24:00")).toBe("midnight");
    expect(clock("00:30")).toBe("12:30am");
  });

  it("summarises a day, naming an overnight close as next day (but not midnight)", () => {
    expect(dayLine({ weekday: 1, windows: [] })).toBe("Closed");
    expect(
      dayLine({
        weekday: 5,
        windows: [
          { opens: "09:00", closes: "17:00" },
          { opens: "18:00", closes: "02:00" },
        ],
      }),
    ).toBe("9am–5pm, 6pm–2am next day");
    expect(dayLine({ weekday: 6, windows: [{ opens: "10:00", closes: "00:00" }] })).toBe(
      "10am–midnight",
    );
  });

  it("adds 9–5 to a closed day, 6–10pm after that, and stops at three windows", () => {
    let d = { weekday: 2, windows: [] as { opens: string; closes: string }[] };
    d = addWindow(d);
    expect(d.windows).toEqual([FIRST_WINDOW]);
    d = addWindow(addWindow(d));
    expect(d.windows).toEqual([FIRST_WINDOW, LATER_WINDOW, LATER_WINDOW]);
    expect(canAddWindow(d)).toBe(false);
    expect(addWindow(d)).toBe(d);
  });

  it("copies one day's windows to others without sharing objects", () => {
    const week = toWeek([{ weekday: 1, opens: "08:00", closes: "16:00" }]);
    const copied = copyDay(week, 1, [2, 3, 4, 5]);
    expect(copied.filter((d) => d.windows.length === 1).map((d) => d.weekday)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(copied[1]?.windows[0]).not.toBe(copied[0]?.windows[0]);
    expect(copied[5]?.windows).toEqual([]);
  });
});
