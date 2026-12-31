// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { HoursList } from "./HoursList";

it("[P5-14] says which day is today in words, once", () => {
  // 31 Dec 2026 is a Thursday.
  render(<HoursList hours={[]} today="2026-12-31" />);
  expect(screen.getAllByRole("term").map((d) => d.textContent)).toEqual([
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday (today)",
    "Friday",
    "Saturday",
    "Sunday",
  ]);
});
