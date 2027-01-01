import { describe, expect, it } from "vitest";
import {
  birthdayMonthText,
  CUSTOMER_FILTERS,
  customerStateKey,
  displayName,
  filtersOf,
  memberIdText,
} from "./view";

describe("[P2-13] admin customers view", () => {
  it("shows erased over blocked over erasure pending over active", () => {
    expect(customerStateKey({ erased: true, blocked: true, erasurePending: true })).toBe("erased");
    expect(customerStateKey({ erased: false, blocked: true, erasurePending: true })).toBe(
      "blocked",
    );
    expect(customerStateKey({ erased: false, blocked: false, erasurePending: true })).toBe(
      "erasurePending",
    );
    expect(customerStateKey({ erased: false, blocked: false })).toBe("active");
  });

  it("turns the one Show choice into the search's filter object", () => {
    expect(filtersOf("")).toEqual({});
    for (const f of CUSTOMER_FILTERS) expect(filtersOf(f)).toEqual({ [f]: true });
  });

  it("names the birthday month, or a dash when there is none or it is out of range", () => {
    expect(birthdayMonthText(1)).toBe("January");
    expect(birthdayMonthText(12)).toBe("December");
    expect(birthdayMonthText(null)).toBe("—");
    expect(birthdayMonthText(0)).toBe("—");
    expect(birthdayMonthText(13)).toBe("—");
  });

  it('shows "No name yet" for an account with no name, the name otherwise', () => {
    expect(displayName("")).toBe("No name yet");
    expect(displayName("   ")).toBe("No name yet");
    expect(displayName("Priya Shah")).toBe("Priya Shah");
  });

  it("[P5-14] shows a member ID as the shop's screens do", () => {
    expect(memberIdText("A3WZBV")).toBe("A3W-ZBV");
  });
});
