import { describe, expect, it } from "vitest";
import {
  appealDecideInput,
  appealInput,
  decideInput,
  parseOnSightRef,
  REASON_REQUIRED,
  reportInput,
} from "./input";
import { slaDueAt, slaLeftMs } from "./policy";

const ID = "8B0C1B52-61C4-4CF4-9A0E-0C3C3C0D1E2F";
const id = ID.toLowerCase();

describe("[P4-04] moderation inputs (plan §4.2, §5; D5, D11)", () => {
  it("a report needs a reason that fits its target; details are trimmed, ≤ 500 characters, and a 5,000-character paste is refused", () => {
    const base = { kind: "listing", targetId: ID, reason: "scam", turnstileToken: "t" };
    expect(reportInput.parse({ ...base, details: "  Paid, never arrived  " })).toEqual({
      ...base,
      targetId: id,
      details: "Paid, never arrived",
    });
    expect(reportInput.parse({ ...base, details: "   " }).details).toBeNull();
    expect(reportInput.parse(base).details).toBeNull();
    expect(reportInput.safeParse({ ...base, details: "x".repeat(500) }).success).toBe(true);
    expect(reportInput.safeParse({ ...base, details: "x".repeat(501) }).success).toBe(false);
    expect(reportInput.safeParse({ ...base, details: "x".repeat(5_000) }).success).toBe(false);
    // A reason from another target's list, none at all, or no security token: refused.
    expect(reportInput.safeParse({ ...base, reason: "harassment" }).success).toBe(false);
    expect(reportInput.safeParse({ ...base, reason: undefined }).success).toBe(false);
    expect(reportInput.safeParse({ ...base, turnstileToken: "" }).success).toBe(false);
    // A seller by public code; feedback names the team's shop.
    expect(
      reportInput.safeParse({
        kind: "seller",
        sellerCode: "0123456789ab",
        reason: "impersonation",
        turnstileToken: "t",
      }).success,
    ).toBe(true);
    expect(
      reportInput.safeParse({
        kind: "seller",
        sellerCode: "ILOU12345678",
        reason: "scam",
        turnstileToken: "t",
      }).success,
    ).toBe(false);
    expect(
      reportInput.safeParse({
        kind: "feedback",
        targetId: ID,
        reason: "abusive",
        turnstileToken: "t",
      }).success,
    ).toBe(false);
  });

  it("remove, warn and suspend need a reason of 3–500 characters (the database checks it again); approve and dismiss don't", () => {
    const base = { itemId: ID, expectedVersion: 1 };
    const refused = decideInput.safeParse({ ...base, action: "remove" });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toBe(REASON_REQUIRED);
    expect(decideInput.safeParse({ ...base, action: "warn", reason: "  " }).success).toBe(false);
    expect(decideInput.safeParse({ ...base, action: "suspend", reason: "no" }).success).toBe(false);
    expect(
      decideInput.safeParse({ ...base, action: "remove", reason: "x".repeat(501) }).success,
    ).toBe(false);
    expect(decideInput.parse({ ...base, action: "remove", reason: " Counterfeit " }).reason).toBe(
      "Counterfeit",
    );
    expect(decideInput.parse({ ...base, action: "approve" }).reason).toBeNull();
    expect(decideInput.safeParse({ ...base, action: "appeal_grant" }).success).toBe(false);
    expect(appealDecideInput.safeParse({ appealId: ID, grant: false }).success).toBe(false);
    expect(appealDecideInput.safeParse({ appealId: ID, grant: true }).success).toBe(true);
  });

  it("an appeal is 1–1,000 characters", () => {
    expect(appealInput.safeParse({ actionId: ID, text: "   " }).success).toBe(false);
    expect(appealInput.safeParse({ actionId: ID, text: "x".repeat(1_000) }).success).toBe(true);
    expect(appealInput.safeParse({ actionId: ID, text: "x".repeat(1_001) }).success).toBe(false);
  });

  it("'Open by link' takes a listing or seller address, path, id or code, and nothing else", () => {
    expect(parseOnSightRef(`https://mozrewards.co.uk/market/${ID}`)).toEqual({
      kind: "listing",
      listingId: id,
    });
    expect(parseOnSightRef(`/market/${id}/`)).toEqual({ kind: "listing", listingId: id });
    expect(parseOnSightRef(` ${id} `)).toEqual({ kind: "listing", listingId: id });
    expect(parseOnSightRef("https://mozrewards.co.uk/market/sellers/0123456789ab")).toEqual({
      kind: "seller",
      sellerCode: "0123456789ab",
    });
    expect(parseOnSightRef("0123456789ab")).toEqual({ kind: "seller", sellerCode: "0123456789ab" });
    for (const bad of [
      "",
      "/market",
      "/market/sell",
      "/shops/abc",
      "javascript:alert(1)",
      "/market/sellers/bad",
    ])
      expect(parseOnSightRef(bad), bad).toBeNull();
  });
});

describe("[P4-04] SLA timer across a clock change (D1)", () => {
  it("a report on Sat 27 Mar 2027 at noon is due 48 real hours later: Mon 29 Mar at 1pm London (BST)", () => {
    const reported = new Date("2027-03-27T12:00:00Z"); // 12:00 GMT
    const due = slaDueAt(reported);
    expect(due.toISOString()).toBe("2027-03-29T12:00:00.000Z");
    const london = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(due);
    expect(london).toBe("29 Mar, 13:00");
    expect(slaLeftMs(due, new Date("2027-03-29T11:00:00Z"))).toBe(3_600_000);
    expect(slaLeftMs(due, new Date("2027-03-29T13:00:00Z"))).toBeLessThan(0);
  });
});
