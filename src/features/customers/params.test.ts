import { describe, expect, it } from "vitest";
import { customersHref, exportReasonMessage, parseSegment, parseSort } from "./params";

describe("[P2-03] customers page URL", () => {
  it("accepts only known segments and sorts; anything else is the default", () => {
    expect(parseSegment("lapsed")).toBe("lapsed");
    expect(parseSegment("top")).toBe("top");
    for (const bad of [undefined, "", "rating", ["top"], "TOP", "__proto__"])
      expect(parseSegment(bad)).toBe("all");
    expect(parseSort("visits")).toBe("visits");
    for (const bad of [undefined, "name", "stars", ["joined"]])
      expect(parseSort(bad)).toBe("recent");
  });

  it("builds the link without defaults and never with a search", () => {
    expect(customersHref("/dashboard/customers", "all", "recent")).toBe("/dashboard/customers");
    expect(customersHref("/dashboard/customers", "close", "visits")).toBe(
      "/dashboard/customers?segment=close&sort=visits",
    );
  });

  it("turns the download route's reasons into messages and ignores anything else", () => {
    expect(exportReasonMessage("expired")).toMatch(/expired/);
    expect(exportReasonMessage("limited")).toMatch(/wait a minute/);
    expect(exportReasonMessage("denied")).toMatch(/owner/);
    expect(exportReasonMessage("unavailable")).toMatch(/24 hours/);
    for (const bad of [undefined, "", "toString", "<script>", ["expired"]])
      expect(exportReasonMessage(bad)).toBeNull();
  });
});
