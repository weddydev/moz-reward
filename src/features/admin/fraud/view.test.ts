import { describe, expect, it } from "vitest";
import { FRAUD_PENDING_FINAL, FRAUD_RESOLUTIONS } from "@/lib/fraud/flags";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import {
  evidenceLines,
  FAILED_ACTION,
  flagStatus,
  fraudHref,
  parseFraudQuery,
  RULE_OPTIONS,
  ruleExplain,
  ruleLabel,
} from "./view";

const SHOP = "0199d3e0-0000-7000-8000-00000000abcd";

describe("[P4-08] fraud monitor words", () => {
  it("every rule has its own label and explanation; an unknown rule reads as itself", () => {
    const rules = Object.values(FRAUD_RULES);
    expect(RULE_OPTIONS.map((r) => r.value).sort()).toEqual([...rules].sort());
    expect(new Set(rules.map(ruleLabel)).size).toBe(rules.length);
    for (const rule of rules) expect(ruleExplain(rule)).toMatch(/\.$/);
    expect(ruleLabel("made_up")).toBe("made_up");
  });

  it("pending states and action_failed read as what they are (plan §6, M8)", () => {
    expect(flagStatus("open", null)).toEqual({ label: "Open", tone: "open" });
    expect(flagStatus("confirmed", "reversal_requested").label).toBe("Reversal in progress");
    expect(flagStatus("confirmed", "staff_suspension_requested").label).toBe(
      "Suspension in progress",
    );
    expect(flagStatus("confirmed", "void_requested").label).toBe("Void in progress");
    expect(flagStatus("confirmed", "action_failed")).toEqual({
      label: "Action failed",
      tone: "warning",
    });
    expect(flagStatus("dismissed", "dismissed").label).toBe("Dismissed");
    for (const r of FRAUD_RESOLUTIONS) expect(flagStatus("confirmed", r).label).not.toBe("");
  });

  it("[P5-14] the failed note names every action that can fail, the message to the shop included", () => {
    expect(Object.keys(FAILED_ACTION).sort()).toEqual(
      [...Object.keys(FRAUD_PENDING_FINAL), "shop_contacted"].sort(),
    );
    expect(FAILED_ACTION.shop_contacted).toBe("sending the message to the shop");
  });

  it("terminal outcomes read closed; only the worker's pending states and a failure keep their own tones (P4-C close L4)", () => {
    const pending = ["reversal_requested", "staff_suspension_requested", "void_requested"];
    for (const r of FRAUD_RESOLUTIONS) {
      const { tone } = flagStatus("confirmed", r);
      if (r === "action_failed") expect(tone).toBe("warning");
      else if (pending.includes(r)) expect(tone, r).toBe("business");
      else expect(tone, r).toBe("closed");
    }
    // A flag with no resolution recorded (an older row) reads closed too once it isn't open.
    expect(flagStatus("dismissed", null).tone).toBe("closed");
    expect(flagStatus("confirmed", null).tone).toBe("closed");
  });

  it("evidence in words: the shop average line as plan §6 writes it", () => {
    expect(
      evidenceLines(FRAUD_RULES.awardOverShopAverage, {
        shopId: SHOP,
        gold: 1_200,
        windowAwards: 240,
        windowGold: 36_000,
        ratio: 8,
      }),
    ).toEqual([
      "1,200 gold · shop average 150 over 30 days · 8.0×",
      "Average taken from 240 awards.",
    ]);
  });

  it("evidence for each rule kind uses UK dates and never prints an id", () => {
    const lines = [
      ...evidenceLines(FRAUD_RULES.customerDailyAwards, {
        userId: SHOP,
        ukDay: "2026-03-29",
        awards: 11,
      }),
      ...evidenceLines(FRAUD_RULES.staffCustomerWeekly, {
        staffUserId: SHOP,
        weekStart: "2026-10-26",
        awards: 6,
        party: "router",
      }),
      ...evidenceLines(FRAUD_RULES.awardSameDevice, {
        matches: 2,
        signal: "browser+ip",
        party: "approver",
        outsideShop: 0,
      }),
      ...evidenceLines(FRAUD_RULES.deviceManyAccounts, {
        keyKind: "browser",
        accounts: 4,
        ukMonth: "2026-12",
      }),
      ...evidenceLines(FRAUD_RULES.gameScoreImplausible, {
        reason: "too_fast",
        score: 12,
        gameMs: 2_500,
        drops: 13,
      }),
      ...evidenceLines(FRAUD_RULES.gameScorePattern, { perfects: 30, drops: 31, score: 31 }),
      ...evidenceLines(FRAUD_RULES.requestFarFromShop, { distanceKm: 3.1 }),
    ];
    expect(lines).toEqual([
      "11 awards to this customer on 29 Mar 2026 (the limit is 10)",
      "6 awards by one team member to this customer in the week from 26 Oct 2026 (the limit is 5)",
      "The team member passed the requests on to be approved.",
      "2 shared device records · matched on the same browser and network",
      "Seen with the team member who approved it.",
      "Seen in the shop only (it may be the shop's Wi-Fi).",
      "4 customer accounts on one browser and network in Dec 2026",
      "Score 12 · 2.5 s · 13 drops",
      "Refused because the score came too fast for its length.",
      "30 perfect drops of 31 · score 31",
      "Request made 3.1 km from the shop",
    ]);
    expect(lines.join(" ")).not.toContain(SHOP);
  });

  it("a key an older flag lacks drops its part, never the screen", () => {
    expect(evidenceLines(FRAUD_RULES.awardOverShopAverage, { gold: 500 })).toEqual(["500 gold"]);
    expect(evidenceLines(FRAUD_RULES.customerDailyAwards, {})).toEqual([]);
    expect(evidenceLines("made_up", { n: 1 })).toEqual([]);
  });
});

describe("[P4-08] fraud monitor list URL", () => {
  it("parses known values and drops the rest (the default view, never an error)", () => {
    expect(
      parseFraudQuery({
        status: "dismissed",
        severity: "high",
        rule: FRAUD_RULES.gameScorePattern,
        shop: SHOP.toUpperCase(),
        from: "2026-12-01",
        to: "2026-12-11",
        before: "abc_DEF-1",
      }),
    ).toEqual({
      form: {
        status: "dismissed",
        severity: "high",
        rule: FRAUD_RULES.gameScorePattern,
        shop: SHOP,
        from: "2026-12-01",
        to: "2026-12-11",
      },
      before: "abc_DEF-1",
    });
    expect(
      parseFraudQuery({
        status: "deleted",
        severity: "urgent",
        rule: "drop table",
        shop: "not-a-uuid",
        from: "2026-02-30",
        to: ["2026-13-01"],
        before: "<script>",
      }),
    ).toEqual({
      form: { status: "open", severity: "", rule: "", shop: "", from: "", to: "" },
      before: undefined,
    });
  });

  it("builds the list link with the default status and empty filters left out", () => {
    const form = parseFraudQuery({}).form;
    expect(fraudHref(form)).toBe("/admin/fraud");
    expect(fraudHref({ ...form, severity: "high", shop: SHOP }, "c1")).toBe(
      `/admin/fraud?severity=high&shop=${SHOP}&before=c1`,
    );
    expect(fraudHref({ ...form, status: "confirmed" })).toBe("/admin/fraud?status=confirmed");
  });
});
