// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouteStatsTable } from "./RouteStatsTable";
import type { RouteStatsCard } from "./route-stats-view";

afterEach(cleanup);

const card = (route: string): RouteStatsCard => ({
  state: "ok",
  readAgo: "41 s ago",
  more: 0,
  rows: [
    {
      route,
      perMinute: "0.37",
      requests: "22",
      p95: "≤ 50 ms",
      errors: "0%",
      slow: false,
      failing: false,
    },
  ],
});

describe("RouteStatsTable", () => {
  it("[P5-12] a long route wraps only after a slash, never inside a path segment (320 px staging check, 17 Dec)", () => {
    render(<RouteStatsTable card={card("HEAD /api/health/ready")} />);
    const cell = screen.getByRole("cell", { name: "HEAD /api/health/ready" });
    const text = cell.querySelector("[data-route]");
    expect(text).not.toBeNull();
    // Break opportunities sit after each "/" (and at the space after the method) and nowhere else.
    expect(text!.querySelectorAll("wbr")).toHaveLength(3);
    expect(text!.innerHTML).toBe("HEAD /<wbr>api/<wbr>health/<wbr>ready");
    // No class that lets the browser break between any two characters (it squeezed the column to one letter).
    expect(text!.className).not.toMatch(/break-all|overflow-wrap:anywhere/);
  });

  it("[P5-12] the route reads as one string to assistive tech and in text content", () => {
    render(<RouteStatsTable card={card("GET /_next/static")} />);
    expect(screen.getByRole("cell", { name: "GET /_next/static" }).textContent).toBe(
      "GET /_next/static",
    );
  });
});
