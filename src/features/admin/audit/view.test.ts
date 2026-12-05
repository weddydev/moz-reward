import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "@/lib/audit-catalog";
import {
  actionOptions,
  entityLabel,
  entityOptions,
  EXPORT_REFUSALS,
  metaValue,
  NOTE_TEXT,
} from "./view";

describe("[P2-15] audit log page words", () => {
  it("offers every catalogue action once, grouped by category", () => {
    const options = actionOptions();
    expect(options.map((o) => o.value).sort()).toEqual([...AUDIT_ACTIONS].sort());
    // [P2-16] Grouped by category (an <optgroup> each), so a label doesn't repeat its group's name.
    expect(options[0]?.group).toBe("Sign-ins");
    expect(options.find((o) => o.value === "shop.close")).toMatchObject({
      label: "Shop closed",
      group: "Shops and settings",
    });
    expect(options.some((o) => o.label.includes(":"))).toBe(false);
  });

  it("offers entities with readable labels, and words for every note and refusal", () => {
    expect(entityOptions().find((o) => o.value === "audit_logs")?.label).toBe("Audit logs");
    expect(entityLabel("shop_closures")).toBe("Shop closures");
    expect(entityLabel("not_in_the_list")).toBe("not_in_the_list");
    for (const text of [...Object.values(NOTE_TEXT), ...Object.values(EXPORT_REFUSALS)]) {
      expect(text.length).toBeGreaterThan(10);
    }
    expect(Object.keys(EXPORT_REFUSALS).sort()).toEqual(
      ["denied", "limited", "range", "rows", "stepup", "unavailable"].sort(),
    );
  });

  it("shows meta values as text or compact JSON", () => {
    expect(metaValue("x")).toBe("x");
    expect(metaValue({ a: 1 })).toBe('{"a":1}');
    expect(metaValue(undefined)).toBe("");
  });
});
