import { describe, expect, it } from "vitest";
import {
  actionLabel,
  appealTag,
  decisionButtons,
  kindLabel,
  queueHref,
  removeReasonBounds,
  reporterLabel,
  slaBadge,
  sourceLabel,
} from "./view";

const at = (iso: string) => new Date(iso);

describe("admin moderation view (P4-04 plan §4.2)", () => {
  it("[P4-04] SLA badge: hours left, the last 6 hours as a warning, then overdue; minutes under an hour", () => {
    const now = at("2026-12-12T12:00:00Z");
    expect(slaBadge(at("2026-12-14T11:00:00Z"), now)).toEqual({ text: "47 h left", tone: "ok" });
    expect(slaBadge(at("2026-12-12T17:30:00Z"), now)).toEqual({
      text: "5 h left",
      tone: "warning",
    });
    expect(slaBadge(at("2026-12-12T12:40:00Z"), now)).toEqual({
      text: "40 min left",
      tone: "warning",
    });
    expect(slaBadge(at("2026-12-12T11:20:00Z"), now)).toEqual({
      text: "Overdue by 40 min",
      tone: "danger",
    });
    expect(slaBadge(at("2026-12-12T09:00:00Z"), now)).toEqual({
      text: "Overdue by 3 h",
      tone: "danger",
    });
    // Due this very second counts as overdue (the database's `sla_due_at < now()` is the same rule's other side).
    expect(slaBadge(now, now).tone).toBe("danger");
  });

  it("[P4-04] SLA across the 28 Mar 2027 clock change: real hours, not wall-clock hours", () => {
    // Reported 00:30 GMT on 28 Mar; due 48 real hours later (the UK clocks go forward at 01:00).
    const due = at("2027-03-30T00:30:00Z");
    expect(slaBadge(due, at("2027-03-28T00:30:00Z")).text).toBe("48 h left");
  });

  it("[P4-04] queue links keep only the filters that differ from the default view", () => {
    expect(queueHref({})).toBe("/admin/moderation");
    expect(queueHref({ kind: "listing" })).toBe("/admin/moderation?kind=listing");
    expect(queueHref({ status: "decided", breached: true, kind: "seller" })).toBe(
      "/admin/moderation?kind=seller&status=decided&sla=breached",
    );
    expect(queueHref({ kind: "offer" }, "abc")).toBe("/admin/moderation?kind=offer&before=abc");
  });

  it("[P4-04] labels for kinds, sources, actions and the reporter (an erased one has no name)", () => {
    expect(kindLabel("private_offer_flag")).toBe("Private offer flag");
    expect(sourceLabel("new_seller")).toBe("New seller's first listings");
    expect(sourceLabel("keyword")).toBe("Keyword hold");
    expect(actionLabel("appeal_deny")).toBe("Appeal refused");
    expect(reporterLabel({ fullName: "Sam Patel", memberId: "ABC234" })).toBe("Sam · ABC-234");
    expect(reporterLabel({ fullName: null, memberId: null })).toBe("Erased account");
  });

  it("[P4-04] each kind gets its own decisions; reasoned ones open the reason dialog", () => {
    expect(decisionButtons("listing").map((b) => b.action)).toEqual([
      "approve",
      "remove",
      "warn",
      "suspend",
      "dismiss",
    ]);
    // P4-A close C1: a listing waiting for review can't be warned or suspended from (the definer answers held).
    expect(decisionButtons("listing", true).map((b) => b.action)).toEqual([
      "approve",
      "remove",
      "dismiss",
    ]);
    expect(decisionButtons("seller", true).map((b) => b.action)).toEqual([
      "warn",
      "suspend",
      "dismiss",
    ]);
    expect(decisionButtons("seller").map((b) => [b.action, b.reasoned])).toEqual([
      ["warn", true],
      ["suspend", true],
      ["dismiss", false],
    ]);
    expect(decisionButtons("private_offer_flag").map((b) => b.action)).toEqual([
      "remove",
      "dismiss",
    ]);
  });

  it("[P4-04] an offer's removal keeps P3-06's 10–300 reason; everything else 3–500", () => {
    expect(removeReasonBounds("offer", "remove")).toEqual({ min: 10, max: 300 });
    expect(removeReasonBounds("private_offer_flag", "remove")).toEqual({ min: 10, max: 300 });
    expect(removeReasonBounds("listing", "remove")).toEqual({ min: 3, max: 500 });
    expect(removeReasonBounds("seller", "suspend")).toEqual({ min: 3, max: 500 });
  });
});

describe("[P4-10] Appeals tab tag (P4-A close QA Q9)", () => {
  it("[P4-10] a suspension appeal says Suspension, from a listing or a seller item; others say the item kind", () => {
    expect(appealTag({ action: "suspend", itemKind: "listing" })).toBe("Suspension");
    expect(appealTag({ action: "suspend", itemKind: "seller" })).toBe("Suspension");
    expect(appealTag({ action: "remove", itemKind: "listing" })).toBe("Listing");
    expect(appealTag({ action: "warn", itemKind: "seller" })).toBe(kindLabel("seller"));
  });
});
