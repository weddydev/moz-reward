import { describe, expect, it } from "vitest";
import { londonDate } from "@/lib/time";
import { addressLine, areaLine, knownStatusLabel, statusLabel, weekRows } from "./view";

describe("[P1-02] landing view helpers", () => {
  it("status line for each open state, with midnight and other-day openings", () => {
    expect(statusLabel({ state: "open", closesAt: "17:30" }, "2026-11-17")).toEqual({
      tone: "open",
      text: "Open · closes 17:30",
    });
    expect(statusLabel({ state: "open", closesAt: "24:00" }, "2026-11-17").text).toBe(
      "Open · closes midnight",
    );
    expect(
      statusLabel({ state: "closes_soon", closesAt: "02:00", minutesLeft: 12 }, "2026-11-17").text,
    ).toBe("Closes soon · 02:00");
    expect(
      statusLabel({ state: "opens_at", opensAt: "09:00", date: "2026-11-17" }, "2026-11-17").text,
    ).toBe("Closed · opens 09:00");
    // 19 Nov 2026 is a Thursday.
    expect(
      statusLabel({ state: "opens_at", opensAt: "09:00", date: "2026-11-19" }, "2026-11-17").text,
    ).toBe("Closed · opens Thu 09:00");
    expect(statusLabel({ state: "closed" }, "2026-11-17")).toEqual({
      tone: "closed",
      text: "Closed",
    });
  });

  it("week rows run Monday first, join split days, and mark missing days closed", () => {
    const rows = weekRows([
      { weekday: 1, opens: "13:00", closes: "17:00" },
      { weekday: 1, opens: "08:00", closes: "11:00" },
      { weekday: 5, opens: "18:00", closes: "02:00" },
      { weekday: 6, opens: "10:00", closes: "24:00" },
    ]);
    expect(rows[0]).toEqual({ day: "Monday", times: "08:00–11:00, 13:00–17:00" });
    expect(rows[1]).toEqual({ day: "Tuesday", times: "Closed" });
    expect(rows[4]).toEqual({ day: "Friday", times: "18:00–02:00" });
    expect(rows[5]).toEqual({ day: "Saturday", times: "10:00–midnight" });
    expect(rows[6]?.day).toBe("Sunday");
    expect(weekRows([]).every((r) => r.times === "Closed")).toBe(true);
  });

  it("area and address lines skip missing parts", () => {
    expect(areaLine("cafe", "Shoreditch")).toBe("Café · Shoreditch");
    expect(areaLine("cafe", null)).toBe("Café");
    expect(areaLine("nail-bar", "Leeds")).toBe("Nail bar · Leeds");
    expect(addressLine(["12 High St", null, " ", "London", "E1 6AN"])).toBe(
      "12 High St, London, E1 6AN",
    );
    expect(addressLine([null, ""])).toBeNull();
  });

  it("London date flips at London midnight, in BST and GMT", () => {
    expect(londonDate(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02");
    expect(londonDate(new Date("2026-12-01T23:30:00Z"))).toBe("2026-12-01");
  });
});

describe("[P3-14] a shop with no opening hours shows no status (QA Q8: not 'Closed' beside 'Happy hour now')", () => {
  const now = new Date("2026-12-08T15:30:00Z"); // a Tuesday, 15:30 London
  it("[P3-14] no hours at all → null; with hours → the usual label", () => {
    expect(knownStatusLabel({ hours: [], closures: [] }, now)).toBeNull();
    expect(
      knownStatusLabel(
        { hours: [{ weekday: 2, opens: "09:00", closes: "17:00" }], closures: [] },
        now,
      ),
    ).toEqual({ tone: "open", text: "Open · closes 17:00" });
    expect(
      knownStatusLabel(
        { hours: [{ weekday: 3, opens: "09:00", closes: "17:00" }], closures: [] },
        now,
      )?.tone,
    ).toBe("closed");
  });
});

describe("[DI-03] the status line on the shop's own clock", () => {
  const hours = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    opens: "09:00",
    closes: "22:00",
  }));
  const line = (iso: string, country?: string) =>
    knownStatusLabel({ hours, closures: [] }, new Date(iso), country)?.text;

  it("Riyadh: open in the evening, closed at 22:30, and 'opens 09:00' (today) after its midnight", () => {
    expect(line("2026-12-23T18:00:00Z", "SA")).toBe("Open · closes 22:00");
    expect(line("2026-12-23T19:30:00Z", "SA")).toBe("Closed · opens Thu 09:00");
    expect(line("2026-12-23T21:30:00Z", "SA")).toBe("Closed · opens 09:00");
    expect(line("2026-12-23T19:30:00Z")).toBe("Open · closes 22:00");
  });
});
