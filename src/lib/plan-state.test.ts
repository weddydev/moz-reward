import { describe, expect, it } from "vitest";
import { shopRedeemable } from "./loyalty/redeem";
import {
  PLAN_ACTIONS,
  PLAN_MATRIX,
  dueReminder,
  effectiveShopStatus,
  nextShopStatus,
  planAllows,
  planBlockedMessage,
  planStatusOn,
  type PlanAction,
  type PlanDates,
  type ShopStatus,
} from "./plan-state";
import { addDays } from "./time";

const monthly = (expiresOn: string): PlanDates => ({ type: "monthly", expiresOn });
const lifetime: PlanDates = { type: "lifetime", expiresOn: null };
const at = (iso: string): Date => new Date(iso);

describe("[P2-10] plan state: the date-driven states (PRODUCT §15)", () => {
  const plan = monthly("2027-01-31");

  it("[P2-10] active while more than 14 UK days are left", () => {
    expect(planStatusOn(plan, "2026-12-01")).toBe("active");
    expect(planStatusOn(plan, "2027-01-16")).toBe("active"); // 15 days left
  });

  it("[P2-10] expiring from 14 days before the expiry through the expiry day itself", () => {
    expect(planStatusOn(plan, "2027-01-17")).toBe("expiring"); // 14 left
    expect(planStatusOn(plan, "2027-01-30")).toBe("expiring"); // 1 left
    expect(planStatusOn(plan, "2027-01-31")).toBe("expiring"); // expires today: still paid for
  });

  it("[P2-10] grace for the 7 UK days after the expiry day", () => {
    expect(planStatusOn(plan, "2027-02-01")).toBe("grace");
    expect(planStatusOn(plan, "2027-02-07")).toBe("grace"); // the 7th grace day
  });

  it("[P2-10] restricted from the 8th day after the expiry, and it stays restricted", () => {
    expect(planStatusOn(plan, "2027-02-08")).toBe("restricted");
    expect(planStatusOn(plan, "2028-06-01")).toBe("restricted");
  });

  it("[P2-10] a lifetime plan is active on every day and never transitions", () => {
    for (const day of ["2026-01-01", "2027-03-28", "2026-10-25", "2099-12-31"]) {
      expect(planStatusOn(lifetime, day)).toBe("active");
      expect(nextShopStatus("active", lifetime, day)).toBe("active");
    }
  });

  it("[P2-10] the full walk: every day lands in exactly the state its day count gives", () => {
    const seen: string[] = [];
    for (let i = -20; i <= 10; i++) {
      const s = planStatusOn(plan, addDays("2027-01-31", i));
      if (seen.at(-1) !== s) seen.push(s);
    }
    expect(seen).toEqual(["active", "expiring", "grace", "restricted"]);
  });

  it("[P2-10] a monthly plan without an expiry is refused (the plans CHECK makes it impossible)", () => {
    expect(() => planStatusOn({ type: "monthly", expiresOn: null }, "2027-01-01")).toThrow();
    expect(() => planStatusOn(monthly("not-a-date"), "2027-01-01")).toThrow();
  });
});

describe("[P2-10] plan state: transitions the daily job applies", () => {
  const plan = monthly("2027-01-31");

  it("[P2-10] active → expiring → grace → restricted on the right UK days", () => {
    expect(nextShopStatus("active", plan, "2027-01-17")).toBe("expiring");
    expect(nextShopStatus("expiring", plan, "2027-02-01")).toBe("grace");
    expect(nextShopStatus("grace", plan, "2027-02-08")).toBe("restricted");
  });

  it("[P2-10] no change when the state already matches (a second run the same day is a no-op)", () => {
    expect(nextShopStatus("expiring", plan, "2027-01-20")).toBe("expiring");
    expect(nextShopStatus("restricted", plan, "2027-03-01")).toBe("restricted");
  });

  it("[P2-10] a missed day catches up: active jumps straight to the state its dates give", () => {
    expect(nextShopStatus("active", plan, "2027-02-03")).toBe("grace");
    expect(nextShopStatus("active", plan, "2027-02-20")).toBe("restricted");
    expect(nextShopStatus("expiring", plan, "2027-02-08")).toBe("restricted");
  });

  it("[P2-10] a renewal in grace or restricted goes back to active at once (dates moved later)", () => {
    const renewed = monthly("2027-03-08"); // renewed on 8 Feb for one month
    expect(nextShopStatus("grace", renewed, "2027-02-03")).toBe("active");
    expect(nextShopStatus("restricted", renewed, "2027-02-08")).toBe("active");
    expect(effectiveShopStatus("restricted", renewed, at("2027-02-08T10:00:00Z"))).toBe("active");
  });

  it("[P2-10] a renewal while expiring that still ends within 14 days stays expiring", () => {
    expect(nextShopStatus("expiring", monthly("2027-02-10"), "2027-01-31")).toBe("expiring");
  });

  it("[P2-10] suspended and closed are the admin's: the job never moves them, whatever the dates", () => {
    for (const day of ["2027-01-01", "2027-01-20", "2027-02-03", "2027-05-01"]) {
      expect(nextShopStatus("suspended", plan, day)).toBe("suspended");
      expect(nextShopStatus("closed", plan, day)).toBe("closed");
    }
  });

  it("[P2-10] pending is left to the activation: the job never activates a shop", () => {
    expect(nextShopStatus("pending", plan, "2027-01-01")).toBe("pending");
    expect(nextShopStatus("pending", null, "2027-01-01")).toBe("pending");
  });

  it("[P2-10] a shop without a plan row keeps its stored status (nothing to compute from)", () => {
    expect(nextShopStatus("active", null, "2027-01-01")).toBe("active");
  });

  it("[P2-10] activation lands in the state its dates give (expiry < 14 days ahead → expiring)", () => {
    expect(planStatusOn(monthly("2027-01-10"), "2027-01-01")).toBe("expiring");
    expect(planStatusOn(monthly("2027-02-01"), "2027-01-01")).toBe("active");
    expect(planStatusOn(lifetime, "2027-01-01")).toBe("active");
  });

  it("[P2-10] a suspended shop restored lands in the state its dates give", () => {
    // Suspended on 10 Jan; the plan expired meanwhile. Restoring = the date state on the restore day.
    expect(planStatusOn(plan, "2027-01-25")).toBe("expiring");
    expect(planStatusOn(plan, "2027-02-04")).toBe("grace");
    expect(planStatusOn(plan, "2027-04-01")).toBe("restricted");
    expect(planStatusOn(lifetime, "2027-04-01")).toBe("active");
  });
});

describe("[P2-10] plan state: exact Europe/London day boundaries incl. both DST change days", () => {
  it("[P2-10] the state turns at 00:00 UK time, not 00:00 UTC (BST)", () => {
    const plan = monthly("2027-07-01");
    // 23:30 UTC on 1 Jul is 00:30 BST on 2 Jul: the first grace day.
    expect(effectiveShopStatus("expiring", plan, at("2027-07-01T22:59:59Z"))).toBe("expiring");
    expect(effectiveShopStatus("expiring", plan, at("2027-07-01T23:00:00Z"))).toBe("grace");
  });

  it("[P2-10] spring change day (28 Mar 2027, 23 h): restricted begins at 00:00 GMT", () => {
    const plan = monthly("2027-03-20"); // grace 21–27 Mar, restricted from 28 Mar
    expect(effectiveShopStatus("grace", plan, at("2027-03-27T23:59:59Z"))).toBe("grace");
    expect(effectiveShopStatus("grace", plan, at("2027-03-28T00:00:00Z"))).toBe("restricted");
  });

  it("[P2-10] autumn change day (25 Oct 2026, 25 h): restricted begins at 00:00 BST", () => {
    const plan = monthly("2026-10-17"); // grace 18–24 Oct, restricted from 25 Oct
    expect(effectiveShopStatus("grace", plan, at("2026-10-24T22:59:59Z"))).toBe("grace");
    expect(effectiveShopStatus("grace", plan, at("2026-10-24T23:00:00Z"))).toBe("restricted");
  });

  it("[P2-10] a plan expiring on the spring change day: expiring through 23:59 BST, grace after", () => {
    const plan = monthly("2027-03-28");
    expect(effectiveShopStatus("expiring", plan, at("2027-03-28T00:30:00Z"))).toBe("expiring");
    expect(effectiveShopStatus("expiring", plan, at("2027-03-28T22:59:59Z"))).toBe("expiring");
    expect(effectiveShopStatus("expiring", plan, at("2027-03-28T23:00:00Z"))).toBe("grace");
    expect(effectiveShopStatus("grace", plan, at("2027-04-04T22:59:59Z"))).toBe("grace");
    expect(effectiveShopStatus("grace", plan, at("2027-04-04T23:00:00Z"))).toBe("restricted");
  });

  it("[P2-10] a plan expiring on the autumn change day: expiring through 23:59 GMT, grace after", () => {
    const plan = monthly("2026-10-25");
    // 00:30 BST on 25 Oct is 23:30 UTC on 24 Oct; the 25th lasts 25 hours.
    expect(effectiveShopStatus("expiring", plan, at("2026-10-24T23:30:00Z"))).toBe("expiring");
    expect(effectiveShopStatus("expiring", plan, at("2026-10-25T23:59:59Z"))).toBe("expiring");
    expect(effectiveShopStatus("expiring", plan, at("2026-10-26T00:00:00Z"))).toBe("grace");
  });

  it("[P2-10] expiring starts on a change day at 00:00 UK time", () => {
    const plan = monthly("2027-04-11"); // 14 days before = 28 Mar 2027 (spring)
    expect(effectiveShopStatus("active", plan, at("2027-03-27T23:59:59Z"))).toBe("active");
    expect(effectiveShopStatus("active", plan, at("2027-03-28T00:00:00Z"))).toBe("expiring");
    const autumn = monthly("2026-11-08"); // 14 days before = 25 Oct 2026 (autumn)
    expect(effectiveShopStatus("active", autumn, at("2026-10-24T22:59:59Z"))).toBe("active");
    expect(effectiveShopStatus("active", autumn, at("2026-10-24T23:00:00Z"))).toBe("expiring");
  });

  it("[P2-10] the effective status keeps admin states and pending whatever the instant", () => {
    const plan = monthly("2026-10-17");
    expect(effectiveShopStatus("suspended", plan, at("2027-01-01T12:00:00Z"))).toBe("suspended");
    expect(effectiveShopStatus("closed", plan, at("2027-01-01T12:00:00Z"))).toBe("closed");
    expect(effectiveShopStatus("pending", null, at("2027-01-01T12:00:00Z"))).toBe("pending");
  });
});

describe("[P2-10] plan reminders: 14, 7 and 1 days before the expiry, each once", () => {
  const expiresOn = "2027-01-31";
  const plan = monthly(expiresOn);

  /** Runs the daily job on `days`, keeping the sent reminders as the job's dedupe rows would. */
  function run(days: readonly string[], expirySetOn: string): Array<[string, number]> {
    const sent: number[] = [];
    const log: Array<[string, number]> = [];
    for (const today of days) {
      const due = dueReminder({ plan, expirySetOn, sent, today });
      if (due !== null) {
        sent.push(due);
        log.push([today, due]);
      }
    }
    return log;
  }
  const everyDay = (from: string, to: string): string[] => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  };

  it("[P2-10] daily runs send exactly 14, 7 and 1 on their days", () => {
    expect(run(everyDay("2026-12-01", "2027-02-20"), "2026-12-01")).toEqual([
      ["2027-01-17", 14],
      ["2027-01-24", 7],
      ["2027-01-30", 1],
    ]);
  });

  it("[P2-10] the job run twice a day sends nothing twice", () => {
    const days = everyDay("2026-12-01", "2027-02-20").flatMap((d) => [d, d]);
    expect(run(days, "2026-12-01").map(([, n]) => n)).toEqual([14, 7, 1]);
  });

  it("[P2-10] a missed reminder day is caught up the next run, once", () => {
    const days = everyDay("2026-12-01", "2027-02-20").filter((d) => d !== "2027-01-24");
    expect(run(days, "2026-12-01")).toEqual([
      ["2027-01-17", 14],
      ["2027-01-25", 7],
      ["2027-01-30", 1],
    ]);
  });

  it("[P2-10] a missed 1-day reminder still goes on the expiry day, never after it", () => {
    const skipEve = everyDay("2026-12-01", "2027-02-20").filter((d) => d !== "2027-01-30");
    expect(run(skipEve, "2026-12-01").at(-1)).toEqual(["2027-01-31", 1]);
    const skipBoth = everyDay("2026-12-01", "2027-02-20").filter(
      (d) => d !== "2027-01-30" && d !== "2027-01-31",
    );
    expect(run(skipBoth, "2026-12-01").map(([, n]) => n)).toEqual([14, 7]);
  });

  it("[P2-10] a gap across two reminder days sends only the most recent one (the older is stale)", () => {
    const days = everyDay("2026-12-01", "2027-02-20").filter(
      (d) => d < "2027-01-15" || d > "2027-01-26",
    );
    expect(run(days, "2026-12-01")).toEqual([
      ["2027-01-27", 7],
      ["2027-01-30", 1],
    ]);
  });

  it("[P2-10] an expiry less than 14 days after activation sends only the reminders still ahead", () => {
    // Activated 21 Jan with expiry 31 Jan (10 days): the 14-day point (17 Jan) was already past.
    expect(run(everyDay("2027-01-21", "2027-02-20"), "2027-01-21")).toEqual([
      ["2027-01-24", 7],
      ["2027-01-30", 1],
    ]);
    // Activated 25 Jan (6 days): only the 1-day reminder.
    expect(run(everyDay("2027-01-25", "2027-02-20"), "2027-01-25")).toEqual([["2027-01-30", 1]]);
  });

  it("[P2-10] the reminder whose day is the activation day itself is still ahead and is sent", () => {
    expect(run(everyDay("2027-01-24", "2027-02-01"), "2027-01-24")).toEqual([
      ["2027-01-24", 7],
      ["2027-01-30", 1],
    ]);
  });

  it("[P2-10] no reminder after the expiry, for a lifetime plan, or before the 14-day point", () => {
    expect(dueReminder({ plan, expirySetOn: "2026-12-01", sent: [], today: "2027-02-01" })).toBe(
      null,
    );
    expect(
      dueReminder({ plan: lifetime, expirySetOn: "2026-12-01", sent: [], today: "2027-01-30" }),
    ).toBe(null);
    expect(dueReminder({ plan, expirySetOn: "2026-12-01", sent: [], today: "2027-01-16" })).toBe(
      null,
    );
  });

  it("[P2-10] a renewal starts a fresh set for the new expiry (dedupe is per expiry date)", () => {
    // Renewed on 25 Jan (7 already sent for 31 Jan) to 28 Feb: the new expiry owes 14, 7 and 1 again.
    const renewed = monthly("2027-02-28");
    const sent: number[] = [];
    const log: number[] = [];
    for (const today of everyDay("2027-01-25", "2027-03-10")) {
      const due = dueReminder({ plan: renewed, expirySetOn: "2027-01-25", sent, today });
      if (due !== null) {
        sent.push(due);
        log.push(due);
      }
    }
    expect(log).toEqual([14, 7, 1]);
  });
});

describe("[P2-10] the shop state matrix, cell by cell (PRODUCT §15)", () => {
  type Column = "active" | "restricted" | "suspended" | "closed";
  /** PRODUCT §15's table, row by row, as allowed / not allowed (closed redeem: within 30 days only). */
  const PRODUCT_15: Record<PlanAction, Record<Column, boolean | "30 days">> = {
    join: { active: true, restricted: true, suspended: false, closed: false },
    "customer-request": { active: true, restricted: true, suspended: false, closed: false },
    approve: { active: true, restricted: true, suspended: false, closed: false },
    redeem: { active: true, restricted: true, suspended: false, closed: "30 days" },
    "offer-claim": { active: true, restricted: true, suspended: false, closed: false },
    "offer-create": { active: true, restricted: false, suspended: false, closed: false },
    "daily-drop": { active: true, restricted: false, suspended: false, closed: false },
    announcement: { active: true, restricted: false, suspended: false, closed: false },
    "push-marketing": { active: true, restricted: false, suspended: false, closed: false },
    "push-transactional": { active: true, restricted: true, suspended: true, closed: true },
    "game-reward": { active: true, restricted: true, suspended: false, closed: false },
    "staff-invite": { active: true, restricted: false, suspended: false, closed: false },
    "offer-listing": { active: true, restricted: true, suspended: false, closed: false },
    featured: { active: true, restricted: false, suspended: false, closed: false },
    "owner-customer-export": { active: true, restricted: true, suspended: false, closed: false },
    "customer-own-export": { active: true, restricted: true, suspended: true, closed: true },
    "dashboard-edit": { active: true, restricted: false, suspended: false, closed: false },
    // P4-09 (DECISIONS 12 Dec "P4-09" 3): platform broadcasts reach the active column only.
    "platform-broadcast": { active: true, restricted: false, suspended: false, closed: false },
  };
  const now = at("2027-03-01T12:00:00Z");
  const closedRecently = { closedAt: at("2027-02-10T12:00:00Z"), now };
  const closedLongAgo = { closedAt: at("2027-01-01T12:00:00Z"), now };

  it("[P2-10] the matrix names every action once and matches PRODUCT §15", () => {
    expect([...PLAN_ACTIONS].sort()).toEqual(Object.keys(PRODUCT_15).sort());
    expect(Object.keys(PLAN_MATRIX).sort()).toEqual(Object.keys(PRODUCT_15).sort());
  });

  for (const action of Object.keys(PRODUCT_15) as PlanAction[]) {
    for (const column of ["active", "restricted", "suspended", "closed"] as const) {
      const cell = PRODUCT_15[action][column];
      it(`[P2-10] ${action} × ${column}: ${String(cell)}`, () => {
        if (cell === "30 days") {
          expect(planAllows(action, column, closedRecently)).toBe(true);
          expect(planAllows(action, column, closedLongAgo)).toBe(false);
          expect(planAllows(action, column)).toBe(false); // no closing date: refused
        } else {
          expect(planAllows(action, column, closedRecently)).toBe(cell);
        }
      });
    }
  }

  it("[P2-10] expiring and grace behave exactly as active", () => {
    for (const action of PLAN_ACTIONS) {
      expect(planAllows(action, "expiring")).toBe(planAllows(action, "active"));
      expect(planAllows(action, "grace")).toBe(planAllows(action, "active"));
    }
  });

  it("[P2-10] a pending shop allows nothing but a customer's own data export", () => {
    for (const action of PLAN_ACTIONS) {
      expect(planAllows(action, "pending")).toBe(action === "customer-own-export");
    }
  });

  it("[P2-10] restricted keeps approvals, redemptions and offer claims (PRODUCT §15 dashboard access)", () => {
    for (const action of ["approve", "redeem", "offer-claim"] as const) {
      expect(planAllows(action, "restricted")).toBe(true);
    }
  });

  it("[P2-10] every blocked state has a plain UK English reason", () => {
    const states: ShopStatus[] = ["pending", "restricted", "suspended", "closed"];
    for (const s of states) expect(planBlockedMessage(s)).toMatch(/^[A-Z].+\.$/);
    expect(planBlockedMessage("restricted")).toMatch(/renew/i);
  });
});

describe("[P2-12] C-144: redeem codes keep the matrix's redeem cell", () => {
  it("shopRedeemable (redeem confirm, code creation) answers as planAllows('redeem') for every status", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const statuses = [
      "pending",
      "active",
      "expiring",
      "grace",
      "restricted",
      "suspended",
      "closed",
    ] as const;
    for (const status of statuses) {
      for (const closedDaysAgo of [null, 1, 29, 30, 31]) {
        const closedAt =
          closedDaysAgo === null ? null : new Date(now.getTime() - closedDaysAgo * 86_400_000);
        const label = `${status} closed ${String(closedDaysAgo)} days ago`;
        expect(shopRedeemable({ status, closedAt }, now), label).toBe(
          planAllows("redeem", status, { closedAt, now }),
        );
      }
    }
  });
});
