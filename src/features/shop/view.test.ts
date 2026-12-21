import { describe, expect, it } from "vitest";
import type { VaultView } from "@/features/vault/view";
import {
  closureLabel,
  leaveRestoreBy,
  pendingRequestText,
  receiptRow,
  upcomingClosures,
  vaultCardText,
} from "./view";

const step = (percent: number, title: string, reached: boolean, main = false) => ({
  percent,
  gold: percent * 10,
  title,
  reached,
  main,
  mystery: false,
});

const card = (gold: number, steps: VaultView["steps"]): Pick<VaultView, "ingot" | "steps"> => ({
  ingot: { gold, size: 1_000, fraction: gold / 1_000, percent: Math.floor(gold / 10), label: "" },
  steps,
});

describe("[P1-09] shop page view", () => {
  it("[PD-11] vault card: percent and the next step not reached yet (the gold is on the mini vault)", () => {
    const text = vaultCardText(
      card(320, [
        step(25, "Free drink", true),
        step(50, "Mystery reward", false),
        step(100, "Free coffee & cake", false, true),
      ]),
    );
    expect(text).toEqual({
      percent: 32,
      next: "Next: Mystery reward at 50%",
    });
  });

  it("vault card: a full ingot says the reward is ready; an empty one names the first step", () => {
    expect(vaultCardText(card(1_000, [step(100, "Free lunch", true, true)])).next).toBe(
      "Ingot full: Free lunch is ready",
    );
    expect(vaultCardText(card(0, [step(100, "Free lunch", false, true)])).next).toBe(
      "Next: Free lunch at 100%",
    );
  });

  it("closures: today and later only, in date order, labelled `Thu 20 Nov 2026`", () => {
    const rows = upcomingClosures(
      [
        { date: "2026-11-22", note: "Staff training" },
        { date: "2026-11-18", note: "Yesterday" },
        { date: "2026-11-19", note: null },
      ],
      "2026-11-19",
    );
    expect(rows).toEqual([
      { date: "2026-11-19", label: "Today", note: null },
      { date: "2026-11-22", label: "Sun 22 Nov 2026", note: "Staff training" },
    ]);
    expect(closureLabel("2026-12-25", "2026-11-19")).toBe("Fri 25 Dec 2026");
  });

  it("leave: the restore window ends 30 days after leaving, as a UK date (across the clock change)", () => {
    expect(leaveRestoreBy(new Date("2026-11-19T10:00:00Z"))).toBe("19 Dec 2026");
    // 23:30 on 1 Mar 2027 in London is still 1 Mar there; 30 days on is 31 Mar (BST from 28 Mar).
    expect(leaveRestoreBy(new Date("2027-03-01T23:30:00Z"))).toBe("31 Mar 2027");
  });
});

describe("[P1-11] pending request copy", () => {
  it("says when it was sent (UK time) and who it waits for", () => {
    expect(
      pendingRequestText(
        { status: "pending", requestedAt: "2026-07-15T16:10:00Z" },
        "Brew & Bloom",
      ),
    ).toEqual({
      title: "Request sent",
      body: "Sent at 17:10. Staff at Brew & Bloom will approve it shortly.",
      expiry: "If it isn’t approved within 24 hours, it expires and you can ask again.",
    });
    expect(
      pendingRequestText(
        { status: "awaiting_owner", requestedAt: "2026-01-15T09:05:00Z" },
        "Pedal & Co.",
      ),
    ).toMatchObject({
      title: "Waiting for the owner",
      body: "Sent at 09:05. It needs the owner of Pedal & Co. to approve it.",
    });
  });
});

describe("[P1-12] recent receipts rows (C-69)", () => {
  it("number, UK date and 24h time, the visit's gold with its bonus, items when there are any", () => {
    const base = { id: "r1", number: 1_204, createdAt: new Date("2026-07-07T13:05:00Z") };
    const snapshot = {
      shopName: "Pedal & Co.",
      address: null,
      vatNumber: null,
      requestedAt: "2026-07-07T13:00:00.000Z",
      approvedAt: "2026-07-07T13:05:00.000Z",
      amountPence: 1_250,
      staffInitials: "SL",
    };
    const data = {
      ...snapshot,
      goldEarned: 100,
      bonusGold: 50,
      items: ["Flat white", "Croissant"],
    };
    expect(receiptRow({ ...base, data })).toEqual({
      id: "r1",
      title: "Receipt 1,204",
      when: "7 Jul 2026, 14:05",
      gold: "+150 gold",
      items: "Flat white, Croissant",
      pdfHref: "/api/me/receipts/r1/pdf",
      // P1-15: the card's view of the same receipt (opening the row prints it); no request time, no customer data.
      receipt: {
        id: "r1",
        number: 1_204,
        shopName: "Pedal & Co.",
        address: null,
        vatNumber: null,
        approvedAt: "2026-07-07T13:05:00.000Z",
        items: ["Flat white", "Croissant"],
        amountPence: 1_250,
        goldEarned: 100,
        bonusGold: 50,
        staffInitials: "SL",
      },
    });
    expect(
      receiptRow({ ...base, data: { ...snapshot, goldEarned: 1_000, bonusGold: 0, items: [] } }),
    ).toMatchObject({
      gold: "+1,000 gold",
      items: null,
    });
  });
});

describe("[DI-03] the customer's request and receipts on the shop's clock", () => {
  it("a request sent at 21:30 in Riyadh says 21:30", () => {
    const open = { status: "pending" as const, requestedAt: "2026-12-22T18:30:00Z" };
    expect(pendingRequestText(open, "Qahwa", "SA").body).toMatch(/^Sent at 21:30\./);
    expect(pendingRequestText(open, "Qahwa").body).toMatch(/^Sent at 18:30\./);
  });

  it("a receipt's row and card carry the shop's clock from its snapshot", () => {
    const row = receiptRow({
      id: "r1",
      number: 1,
      createdAt: new Date("2026-12-22T20:00:00Z"),
      data: {
        shopName: "Chai Point",
        address: null,
        vatNumber: null,
        approvedAt: "2026-12-22T20:00:00.000Z",
        items: [],
        amountPence: null,
        goldEarned: 10,
        bonusGold: 0,
        staffInitials: "SL",
        country: "IN",
      },
    });
    expect(row.when).toBe("23 Dec 2026, 01:30");
    expect(row.receipt.country).toBe("IN");
  });
});
