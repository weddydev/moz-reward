// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DayBars } from "./DayCharts";

const zeros = Array.from({ length: 30 }, (_, i) => ({
  date: `2026-11-${String(i + 1).padStart(2, "0")}`,
  value: 0,
  title: "none",
}));

describe("[P2-16] DayBars: an all-zero period", () => {
  it("[P2-16] says so once, naming the chart, with no table of zero rows to read out", () => {
    const { container } = render(
      <DayBars points={zeros} caption="Rewards redeemed per day" column="Redeemed" testId="c" />,
    );
    expect(container.querySelector("table")).toBeNull();
    expect(screen.getByTestId("c")).toHaveTextContent(
      "Rewards redeemed per day: None in these 30 days.",
    );
  });
});
