import { describe, expect, it } from "vitest";
import { INSERT_ORDER, MOVE_PLAN, type MovedKey } from "./plan";
import { checkValues } from "./values";

/** fu-B-p601tool step D: every value fits its column before Postgres sees it, whose own message would quote it. */
const ID = "01900000-0000-7000-8000-000000000001";
const said = (table: MovedKey, row: Record<string, string | null>): string => {
  try {
    checkValues(table, row);
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("[P6-01] imported values fit their columns", () => {
  it("takes what Postgres writes for each type, and leaves a column out that isn't given", () => {
    expect(said("memberships", { id: ID, tier: "gold", milestonesReached: "{25,50}" })).toBe("");
    expect(said("memberships", { milestonesReached: "{}", progressGold: "-3", leftAt: null })).toBe(
      "",
    );
    expect(said("shops", { quickPicks: "[]", vatNumber: null, weeklyEmail: "true" })).toBe("");
    expect(said("shopHours", { opens: "09:00:00", closes: "24:00:00", weekday: "7" })).toBe("");
    expect(said("shopClosures", { date: "2026-12-25", note: "Zoë’s day" })).toBe("");
    expect(said("rewards", { expiresAt: "2026-12-25 10:00:00.123456+00" })).toBe("");
  });

  it.each([
    ["memberships", "id", "not-a-uuid"],
    ["memberships", "tier", "diamond"],
    ["memberships", "progressGold", "ten"],
    ["memberships", "progressGold", "2147483648"],
    ["memberships", "progressGold", "1e3"],
    ["memberships", "muted", "yes"],
    ["memberships", "milestonesReached", "{25,x}"],
    ["memberships", "joinedAt", "yesterday"],
    ["memberships", "joinedAt", "2026-13-45 10:00:00+00"],
    ["memberships", "joinedAt", null],
    ["shopHours", "weekday", "40000"],
    ["shopHours", "opens", "9am"],
    ["shopClosures", "date", "2026-02-31"],
    ["shopClosures", "note", "a\u0000b"],
    ["shops", "quickPicks", "[broken"],
    ["shops", "quickPicks", "null"],
    ["shops", "quickPicks", '["a\\u0000b"]'],
    ["shops", "location", "POINT(1 2)"],
  ] as const)(
    "refuses %s.%s = %j, naming the column and the row, never the value",
    (table, column, value) => {
      const message = said(table, { id: ID, [column]: value });
      expect(message).toContain(`${table}.${column}`);
      if (column !== "id") expect(message).toContain(ID);
      if (value !== null) expect(message).not.toContain(value);
    },
  );

  it("knows how to check every column the import writes", () => {
    for (const table of INSERT_ORDER)
      for (const [column, cell] of Object.entries(MOVE_PLAN[table].columns)) {
        if ("omit" in cell || "sql" in cell) continue;
        expect(said(table as MovedKey, { [column]: "\u0000" }), `${table}.${column}`).toContain(
          column,
        );
      }
  });
});
