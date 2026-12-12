import { describe, expect, it } from "vitest";
import {
  ACTIONS_BY_KIND,
  DECISION_ACTIONS,
  REPORT_KINDS,
  REPORT_REASON_VALUES,
  REPORT_REASONS,
  reasonRequired,
  reportReasonAllowed,
} from "./policy";

describe("[P4-04] moderation policy (plan §1.1, §5)", () => {
  it("every reason chip is a stored reason, and each target has 'other' last", () => {
    for (const kind of REPORT_KINDS) {
      const reasons = REPORT_REASONS[kind];
      for (const r of reasons) expect(REPORT_REASON_VALUES).toContain(r);
      expect(reasons.at(-1)).toBe("other");
    }
  });

  it("a reason must fit its target", () => {
    expect(reportReasonAllowed("listing", "prohibited_item")).toBe(true);
    expect(reportReasonAllowed("listing", "harassment")).toBe(false);
    expect(reportReasonAllowed("seller", "impersonation")).toBe(true);
    expect(reportReasonAllowed("feedback", "scam")).toBe(false);
    expect(reportReasonAllowed("offer", "nonsense")).toBe(false);
  });

  it("remove, warn, suspend and an appeal denial need a reason; approve and dismiss don't", () => {
    expect(DECISION_ACTIONS.filter((a) => reasonRequired(a))).toEqual([
      "remove",
      "warn",
      "suspend",
    ]);
    expect(reasonRequired("appeal_deny")).toBe(true);
  });

  it("decisions per kind match the database's (moderation_decide): no approve outside listings", () => {
    expect(ACTIONS_BY_KIND.listing).toEqual(["approve", "remove", "warn", "suspend", "dismiss"]);
    expect(ACTIONS_BY_KIND.seller).toEqual(["warn", "suspend", "dismiss"]);
    for (const k of ["feedback", "offer", "private_offer_flag"] as const)
      expect(ACTIONS_BY_KIND[k]).toEqual(["remove", "dismiss"]);
  });
});
