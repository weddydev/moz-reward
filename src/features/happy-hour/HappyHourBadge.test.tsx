// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HappyHours } from "@/lib/loyalty/happy-hour";
import { HappyHourBadge } from "./HappyHourBadge";

const hours = {
  paused: false,
  notify: false,
  // Fridays 14:00–16:00 London, double gold.
  windows: [{ day: 5, start: "14:00", end: "16:00", percent: 200 }],
} as HappyHours;
// Fri 27 Nov 2026, 15:00 London (GMT).
const inside = "2026-11-27T15:00:00.000Z";

// The browser's clock agrees with the server's, so the measured offset (module state in `useServerClock`) is 0.
const at = (iso: string): string => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
  return iso;
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("[P3-14] the compact happy-hour badge (P3-D close Q2 follow-up: the wallet card's top strip)", () => {
  it("[P3-14] shows the bolt and the multiplier; the words stay for assistive tech", () => {
    render(<HappyHourBadge happyHours={hours} serverNow={at(inside)} id="hh" compact />);
    const badge = screen.getByTestId("happy-hour-badge");
    expect(badge.textContent).toBe("Happy hour now · 2×");
    expect(screen.getByText("Happy hour now ·").className).toContain("sr-only");
    // The card link's description reads the same words.
    expect(document.getElementById("hh")?.textContent).toBe("Happy hour now · 2×");
  });

  it("[P3-14] renders nothing outside a window, compact or not", () => {
    render(
      <HappyHourBadge
        happyHours={hours}
        serverNow={at("2026-11-27T16:00:00.000Z")}
        id="hh"
        compact
      />,
    );
    expect(screen.queryByTestId("happy-hour-badge")).toBeNull();
    expect(document.getElementById("hh")?.textContent).toBe("");
  });

  it("[P3-14] the full badge keeps its words on screen", () => {
    render(<HappyHourBadge happyHours={hours} serverNow={at(inside)} />);
    expect(screen.getByTestId("happy-hour-badge").textContent).toBe("Happy hour now");
  });
});
