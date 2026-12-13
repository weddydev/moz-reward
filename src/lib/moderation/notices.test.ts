import { describe, expect, it } from "vitest";
import {
  appealDecidedText,
  appealPath,
  REPORT_ACKNOWLEDGEMENT,
  reportDecidedText,
  reportOutcomeOf,
  sellerNoticeText,
  sellerNoticeTitle,
} from "./notices";

describe("[P4-04] moderation notice copy (plan §5, §6; D1, D7)", () => {
  it("the acknowledgement states the 48-hour review and the outcome to come", () => {
    expect(REPORT_ACKNOWLEDGEMENT).toBe(
      "Thanks. We'll review this within 48 hours and let you know the outcome.",
    );
  });

  it("the reporter's outcome names what they reported and what happened, never who decided", () => {
    expect(reportDecidedText("listing", reportOutcomeOf("remove"))).toBe(
      "We reviewed your report about a listing: we took it down.",
    );
    expect(reportDecidedText("seller", reportOutcomeOf("suspend"))).toBe(
      "We reviewed your report about a seller: we took action.",
    );
    expect(reportDecidedText("offer", reportOutcomeOf("dismiss"))).toBe(
      "We reviewed your report about an offer: it didn't break our rules.",
    );
    expect(reportOutcomeOf("warn")).toBe("actioned");
    expect(reportOutcomeOf("approve")).toBe("no_breach");
  });

  it("the seller's notice says what happened and points to the appeal; the 3rd strike's suspension is named", () => {
    const removed = { action: "remove", kind: "listing", suspended: false } as const;
    expect(sellerNoticeTitle(removed)).toBe("Listing removed");
    expect(sellerNoticeText(removed)).toBe(
      "We removed your listing from the Market. See why and appeal within 30 days.",
    );
    expect(sellerNoticeText({ ...removed, suspended: true })).toContain(
      "You're now suspended from the Market.",
    );
    const suspended = { action: "suspend", kind: "seller", suspended: true } as const;
    expect(sellerNoticeTitle(suspended)).toBe("Market suspension");
    expect(sellerNoticeText(suspended)).toBe(
      "You're suspended from the Market. See why and appeal within 30 days.",
    );
    expect(sellerNoticeText({ action: "warn", kind: "seller", suspended: false })).toContain(
      "your Market account",
    );
    expect(appealPath("8b0c1b52-61c4-4cf4-9a0e-0c3c3c0d1e2f")).toBe(
      "/market/appeals/8b0c1b52-61c4-4cf4-9a0e-0c3c3c0d1e2f",
    );
  });

  it("the appeal's answer: granted (with or without the listing back) or the decision stands", () => {
    expect(appealDecidedText(true, true)).toContain("your listing is live again");
    expect(appealDecidedText(true, false)).toBe(
      "Your appeal was successful: we removed the strike.",
    );
    expect(appealDecidedText(false, false)).toBe(
      "We reviewed your appeal and the decision stands. Open it to see why.",
    );
    // P4-10 (FOLLOWUPS L336): granted, but the seller already has 3 live listings, so this one stays down.
    expect(appealDecidedText(true, false, true)).toBe(
      "Your appeal was successful: we removed the strike. You already have 3 live listings, so this one stays down: post it again once one of them ends.",
    );
    expect(appealDecidedText(false, false, true)).toBe(appealDecidedText(false, false));
    expect(appealDecidedText(true, true, true)).toBe(appealDecidedText(true, true));
  });
});
