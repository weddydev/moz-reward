import { describe, expect, it } from "vitest";
import type { MemberId } from "@/lib/brand";
import type { CustomerRow } from "@/server/repos/customers";
import { customerView, daysAgoLabel, SEGMENT_LABELS, SORT_LABELS, segmentEmpty } from "./view";

const NOW = new Date("2026-11-30T10:00:00Z"); // 10:00 in London (GMT)

const row = (over: Partial<CustomerRow> = {}): CustomerRow => ({
  membershipId: "m1",
  memberUserId: "u1",
  name: "Aisha Khan",
  memberId: "K7Q42M" as MemberId,
  erased: false,
  joinedAt: new Date("2025-01-12T12:00:00Z"),
  leftAt: null,
  visits: 24,
  lastVisitAt: new Date("2026-11-28T09:00:00Z"),
  progressGold: 720,
  ingotsCompleted: 3,
  tier: "silver",
  ingotSize: 1000,
  marketingOptIn: true,
  totalSpendPence: 26850,
  cursor: { num: "1", id: "m1" },
  ...over,
});

describe("[P2-03] customers view: labels", () => {
  it("names every segment and sort, and never offers a star-rating segment or sort (PRODUCT §14)", () => {
    expect(SEGMENT_LABELS).toEqual({
      all: "All members",
      lapsed: "Lapsed 30 days",
      close: "Close to reward",
      top: "Top 10%",
      new: "New this month",
    });
    expect(SORT_LABELS).toEqual({ recent: "Last visit", joined: "Joined", visits: "Visits" });
    const words = JSON.stringify([SEGMENT_LABELS, SORT_LABELS]).toLowerCase();
    expect(words).not.toMatch(/star|rating|review/);
  });

  it("gives each segment its own empty message", () => {
    expect(segmentEmpty("all").title).toBe("No members yet");
    expect(segmentEmpty("lapsed").title).toBe("Nobody has lapsed");
    for (const s of ["close", "top", "new"] as const) {
      expect(segmentEmpty(s).message.length).toBeGreaterThan(10);
    }
  });
});

describe("[P2-03] customers view: days ago (UK calendar days)", () => {
  it("reads Today, Yesterday, then N days ago", () => {
    expect(daysAgoLabel(new Date("2026-11-30T00:30:00Z"), NOW)).toBe("Today");
    expect(daysAgoLabel(new Date("2026-11-29T23:59:00Z"), NOW)).toBe("Yesterday");
    expect(daysAgoLabel(new Date("2026-11-28T09:00:00Z"), NOW)).toBe("2 days ago");
    expect(daysAgoLabel(new Date("2026-10-31T09:00:00Z"), NOW)).toBe("30 days ago");
  });

  it("counts London days across the October clock change (BST → GMT)", () => {
    const now = new Date("2026-10-26T00:30:00Z"); // 00:30 GMT, Mon 26 Oct
    expect(daysAgoLabel(new Date("2026-10-24T23:30:00Z"), now)).toBe("Yesterday"); // 00:30 BST Sun 25 Oct
  });

  it("treats a future time (clock skew) as Today", () => {
    expect(daysAgoLabel(new Date("2026-11-30T11:00:00Z"), NOW)).toBe("Today");
  });
});

describe("[P2-03] customers view: one row", () => {
  it("shows an active member with formatted ID, dates, spend, average and progress", () => {
    expect(customerView(row(), NOW)).toMatchObject({
      id: "m1",
      name: "Aisha Khan",
      memberId: "K7Q-42M",
      status: "active",
      statusLabel: null,
      joined: "12 Jan 2025",
      visits: "24",
      lastVisit: "28 Nov 2026",
      lastVisitAgo: "2 days ago",
      spend: "£268.50",
      averageSpend: "£11.19",
      progressPercent: 72,
      progressLabel: "720 / 1,000 gold",
      tier: "Silver",
      initials: "AK",
    });
  });

  it("shows an erased member as Former member with no PII", () => {
    const v = customerView(row({ erased: true, name: null, memberId: null }), NOW);
    expect(v).toMatchObject({
      name: "Former member",
      memberId: null,
      status: "erased",
      statusLabel: "Former member",
    });
    expect(JSON.stringify(v)).not.toContain("Aisha");
  });

  it("shows a member who left as Left, with progress frozen (still shown, not reset)", () => {
    const v = customerView(row({ leftAt: new Date("2026-11-01T10:00:00Z") }), NOW);
    expect(v).toMatchObject({ status: "left", statusLabel: "Left", progressPercent: 72 });
  });

  it("handles no visits yet, no programme and a nameless profile", () => {
    const v = customerView(
      row({ visits: 0, lastVisitAt: null, totalSpendPence: 0, ingotSize: null, name: null }),
      NOW,
    );
    expect(v).toMatchObject({
      name: "Member",
      lastVisit: "No visits yet",
      lastVisitAgo: null,
      averageSpend: "—",
      progressPercent: 0,
      progressLabel: "No programme yet",
    });
  });

  it("keeps a name with a leading = or RTL text as plain text (React escapes it; no formula meaning on screen)", () => {
    expect(customerView(row({ name: "=HYPERLINK(1)" }), NOW).name).toBe("=HYPERLINK(1)");
    expect(customerView(row({ name: "مريم" }), NOW).name).toBe("مريم");
  });
});

describe("[DI-03] a member's dates on the shop's own calendar", () => {
  it("joined, last visit and how long ago follow the shop's date", () => {
    const now = new Date("2026-12-22T21:30:00Z"); // 00:30 on the 23rd in Riyadh
    const r = row({
      joinedAt: new Date("2026-12-01T22:00:00Z"),
      lastVisitAt: new Date("2026-12-22T20:00:00Z"),
    });
    expect(customerView(r, now, "SA")).toMatchObject({
      joined: "2 Dec 2026",
      lastVisit: "22 Dec 2026",
      lastVisitAgo: "Yesterday",
    });
    expect(customerView(r, now)).toMatchObject({ joined: "1 Dec 2026", lastVisitAgo: "Today" });
  });
});

describe("[P5-14] spend with visits but no amounts", () => {
  const none = { visits: 3, totalSpendPence: 0 };

  it("[P5-14] shows — for both when no amount was ever recorded", () => {
    expect(customerView(row({ ...none, hasAmounts: false }), NOW)).toMatchObject({
      spend: "—",
      averageSpend: "—",
    });
  });

  it("[P5-14] keeps a real £0.00 for both: every amount was reversed", () => {
    expect(customerView(row({ ...none, hasAmounts: true }), NOW)).toMatchObject({
      spend: "£0.00",
      averageSpend: "£0.00",
    });
  });

  it("[P5-14] no visits, or a list row that wasn't asked: as before", () => {
    const v = customerView(row({ visits: 0, totalSpendPence: 0, hasAmounts: false }), NOW);
    expect(v).toMatchObject({ spend: "£0.00", averageSpend: "—" });
    expect(customerView(row(none), NOW)).toMatchObject({ spend: "£0.00", averageSpend: "—" });
  });
});
