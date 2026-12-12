import { describe, expect, it } from "vitest";
import { REPORT_DETAILS_MAX } from "@/lib/moderation/policy";
import {
  appealView,
  decisionsByListing,
  REPORT_REASON_LABELS,
  reportFormProblems,
  reportSheetTitle,
  type OwnActionView,
} from "./view";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const action = (over: Partial<OwnActionView> = {}): OwnActionView => ({
  actionId: "a1",
  itemKind: "listing",
  targetId: "l1",
  action: "remove",
  reason: "Selling a vape.",
  createdAt: "2026-12-10T12:00:00Z",
  appealStatus: null,
  appealUntil: "2027-01-09T12:00:00Z",
  appealReason: null,
  ...over,
});

describe("[P4-04] report sheet model", () => {
  it("[P4-04] every reason a target offers has words", () => {
    for (const r of Object.keys(REPORT_REASON_LABELS))
      expect(REPORT_REASON_LABELS[r as keyof typeof REPORT_REASON_LABELS]).toMatch(/\w/);
  });

  it("[P4-04] titles name what is reported", () => {
    expect(reportSheetTitle("listing")).toBe("Report this listing");
    expect(reportSheetTitle("seller")).toBe("Report this seller");
    expect(reportSheetTitle("offer")).toBe("Report this offer");
    expect(reportSheetTitle("feedback")).toBe("Report this feedback");
  });

  it("[P4-04] a reason is required; details are optional and at most 500 characters (code points)", () => {
    expect(reportFormProblems({ kind: "listing", reason: null, details: "" })).toEqual({
      reason: "Choose a reason.",
    });
    expect(reportFormProblems({ kind: "listing", reason: "scam", details: "" })).toEqual({});
    expect(
      reportFormProblems({
        kind: "listing",
        reason: "scam",
        details: "é".repeat(REPORT_DETAILS_MAX),
      }),
    ).toEqual({});
    expect(
      reportFormProblems({ kind: "listing", reason: "scam", details: "x".repeat(5000) }).details,
    ).toMatch(/500/);
  });

  it("[P4-04] a reason the target doesn't offer is refused (a feedback reason on a listing)", () => {
    expect(reportFormProblems({ kind: "listing", reason: "spam", details: "" }).reason).toBe(
      "Choose a reason.",
    );
  });
});

describe("[P4-04] appeal page model", () => {
  it("[P4-04] a removal within 30 days, not yet appealed: the form shows with the reason", () => {
    const v = appealView(action(), NOW);
    expect(v.title).toBe("Listing removed");
    expect(v.reason).toBe("Selling a vape.");
    expect(v.state).toBe("can_appeal");
    expect(v.until).toBe("9 Jan 2027");
  });

  it("[P4-04] an appeal sent, granted or denied shows its state, never the form", () => {
    expect(appealView(action({ appealStatus: "open" }), NOW).state).toBe("open");
    expect(appealView(action({ appealStatus: "granted" }), NOW).state).toBe("granted");
    expect(appealView(action({ appealStatus: "denied" }), NOW).state).toBe("denied");
  });

  it("[P4-04] (P4-A close QA Q1) a refused appeal shows the moderator's reason; no other state does", () => {
    expect(
      appealView(action({ appealStatus: "denied", appealReason: "Still a vape" }), NOW).refusal,
    ).toBe("Still a vape");
    expect(
      appealView(action({ appealStatus: "granted", appealReason: "x" }), NOW).refusal,
    ).toBeNull();
    expect(appealView(action({ appealStatus: "open" }), NOW).refusal).toBeNull();
  });

  it("[P4-04] past the 30 days with no appeal: expired (also after the listing ended)", () => {
    expect(appealView(action({ appealUntil: "2026-12-11T11:59:59Z" }), NOW).state).toBe("expired");
  });

  it("[P4-04] a warning and a suspension get their own titles", () => {
    expect(appealView(action({ action: "warn" }), NOW).title).toBe("Market warning");
    expect(appealView(action({ action: "warn", itemKind: "seller" }), NOW).what).toMatch(/account/);
    expect(appealView(action({ action: "suspend", itemKind: "seller" }), NOW).title).toBe(
      "Market suspension",
    );
  });
});

describe("[P4-10] My listings: each listing's latest decision (P4-A close QA Q3)", () => {
  it("[P4-10] a removal and a warning both show; the newest decision per listing wins; seller actions are left out", () => {
    const list = decisionsByListing([
      action({ actionId: "w2", targetId: "l2", action: "warn" }),
      action({ actionId: "r1", targetId: "l1", action: "remove" }),
      action({ actionId: "w1", targetId: "l1", action: "warn" }),
      action({ actionId: "s1", itemKind: "seller", targetId: "u1", action: "suspend" }),
    ]);
    expect(list.get("l1")?.actionId).toBe("r1");
    expect(list.get("l2")?.actionId).toBe("w2");
    expect(list.has("u1")).toBe(false);
    expect(list.size).toBe(2);
  });
});
