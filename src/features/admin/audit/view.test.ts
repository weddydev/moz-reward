import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "@/lib/audit-catalog";
import { actionOptions, entityOptions, EXPORT_REFUSALS, metaValue, NOTE_TEXT } from "./view";

describe("[P2-15] audit log page words", () => {
  it("offers every catalogue action once, grouped by category", () => {
    const options = actionOptions();
    expect(options.map((o) => o.value).sort()).toEqual([...AUDIT_ACTIONS].sort());
    expect(options[0]?.label).toMatch(/^Sign-ins: /);
    expect(options.find((o) => o.value === "shop.close")?.label).toBe(
      "Shops and settings: Shop closed",
    );
  });

  it("offers entities with readable labels, and words for every note and refusal", () => {
    expect(entityOptions().find((o) => o.value === "audit_logs")?.label).toBe("audit logs");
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
