// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CountryCode } from "@/lib/countries";
import type { HappyHours } from "@/lib/loyalty/happy-hour";
import { HappyHourStatus } from "./HappyHourStatus";

// Thursday 24 Dec 2026, 15:30 in London.
const NOW = "2026-12-24T15:30:00.000Z";
const hours = (start: string, end: string, paused = false): HappyHours => ({
  paused,
  notify: false,
  windows: [{ day: 4, start, end, percent: 200 }],
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const line = (happyHours: HappyHours, country: CountryCode): string => {
  // The browser's clock agrees with the server's (module state in `useServerClock`).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  render(
    <HappyHourStatus happyHours={happyHours} serverNow={NOW} country={country} empty="none" />,
  );
  return screen.getByTestId("overview-happy-hour-status").textContent;
};

describe("[P3-09] the Overview's happy-hour card names its clock outside the UK (T-31)", () => {
  it.each([
    ["GB", hours("15:00", "17:00"), "On now: 2× gold until 17:00"],
    ["SA", hours("15:00", "17:00"), "On now: 2× gold until 17:00 (London time)"],
    ["GB", hours("18:00", "19:00"), "Next: Thu 18:00–19:00 · 2×"],
    ["IN", hours("18:00", "19:00"), "Next: Thu 18:00–19:00 · 2× (London time)"],
    ["PK", hours("15:00", "17:00", true), "Happy hours are paused."],
  ] as const)("[P3-09] %s: %o reads “%s”", (country, happyHours, text) => {
    expect(line(happyHours, country)).toBe(text);
  });

  it.each([
    // 15:30 in London is 18:30 in Riyadh and 21:00 in Kolkata.
    ["SA", hours("18:00", "19:00"), "On now: 2× gold until 19:00"],
    ["IN", hours("22:00", "23:00"), "Next: Thu 22:00–23:00 · 2×"],
  ] as const)("[IC-3] %s: hours on the shop's own clock need no name: %o", (country, h, text) => {
    expect(line({ ...h, clock: country }, country)).toBe(text);
  });
});
