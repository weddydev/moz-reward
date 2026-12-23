import { describe, expect, it } from "vitest";
import { hourlyTurn } from "./hourly-turn";

const HOUR = 3_600_000;
const at = (hour: number) => new Date(hour * HOUR + 49 * 60_000);

describe("[P5-14] hourlyTurn", () => {
  it("[P5-14] keeps every row and the order, starting one further each hour, and wraps", () => {
    const rows = ["a", "b", "c"];
    expect(hourlyTurn(rows, at(300))).toEqual(["a", "b", "c"]);
    expect(hourlyTurn(rows, at(301))).toEqual(["b", "c", "a"]);
    expect(hourlyTurn(rows, at(302))).toEqual(["c", "a", "b"]);
    expect(hourlyTurn(rows, at(303))).toEqual(["a", "b", "c"]);
    expect(hourlyTurn([], at(1))).toEqual([]);
  });

  it("[P5-14] a run that only gets through one row still reaches each of them in turn", () => {
    const rows = Array.from({ length: 40 }, (_, i) => i);
    const first = rows.map((h) => hourlyTurn(rows, at(1_000 + h))[0]);
    expect(new Set(first).size).toBe(40);
  });
});
