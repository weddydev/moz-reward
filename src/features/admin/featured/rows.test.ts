import { describe, expect, it } from "vitest";
import {
  bookingDefaults,
  type SlotSource,
  slotFields,
  slotRowView,
  takenNow,
  windowFromFields,
} from "./rows";

/** P3-13: the admin Featured page's view of a slot (pure; London time on both DST change days). */
const NOW = new Date("2026-12-07T10:00:00Z");
const H = 3_600_000;
const D = 24 * H;

const slot = (over: Partial<SlotSource> = {}): SlotSource => ({
  id: "0b8f0c1e-1a1a-4c1c-9a1a-000000000001",
  shopName: "Brew & Bloom",
  shopCode: "BREW01",
  country: "GB",
  startsAt: new Date(NOW.getTime() - H),
  endsAt: new Date(NOW.getTime() + 6 * D),
  cancelledAt: null,
  amountPence: null,
  paymentCurrency: null,
  paymentMethod: null,
  paymentReference: null,
  paidOn: null,
  ...over,
});

describe("[P3-13] slot rows", () => {
  it("[P3-13] a running unpaid slot can move (its end), be cancelled and be paid", () => {
    const v = slotRowView(slot(), NOW);
    expect(v).toMatchObject({
      phase: "running",
      phaseLabel: "Running",
      when: "7 Dec 2026, 09:00 to 13 Dec 2026, 10:00",
      payment: null,
      canMove: true,
      canCancel: true,
      canPay: true,
    });
  });

  it("[P3-13] upcoming, ended and cancelled slots: what each may still do", () => {
    const upcoming = slotRowView(slot({ startsAt: new Date(NOW.getTime() + D) }), NOW);
    expect(upcoming).toMatchObject({ phase: "upcoming", phaseLabel: "Upcoming", canMove: true });
    const ended = slotRowView(
      slot({ startsAt: new Date(NOW.getTime() - 3 * D), endsAt: NOW }),
      NOW,
    );
    // An ended slot may still be paid (the money may come later), never moved or cancelled.
    expect(ended).toMatchObject({ phase: "ended", canMove: false, canCancel: false, canPay: true });
    const cancelled = slotRowView(slot({ cancelledAt: new Date(NOW.getTime() - H) }), NOW);
    expect(cancelled).toMatchObject({
      phase: "cancelled",
      phaseLabel: "Cancelled",
      canMove: false,
      canCancel: false,
      canPay: false,
    });
  });

  it("[P3-13] a recorded payment reads as amount, method, day and reference, and can't be recorded again", () => {
    const v = slotRowView(
      slot({
        amountPence: 12_000,
        paymentMethod: "bank_transfer",
        paymentReference: "INV-77",
        paidOn: "2026-12-05",
      }),
      NOW,
    );
    expect(v.payment).toBe("£120.00 · Bank transfer · 5 Dec 2026 · INV-77");
    expect(v.canPay).toBe(false);
    expect(
      slotRowView(slot({ amountPence: 500, paymentMethod: "cash", paidOn: "2026-12-05" }), NOW)
        .payment,
    ).toBe("£5.00 · Cash · 5 Dec 2026");
    const abroad = slotRowView(
      slot({
        country: "IN",
        amountPence: 1_200_000,
        paymentCurrency: "INR",
        paymentMethod: "cash",
        paidOn: "2026-12-05",
      }),
      NOW,
    );
    expect(abroad.payment).toBe("₹12,000.00 · Cash · 5 Dec 2026");
    expect(abroad.currency).toBe("INR");
  });

  it("[P3-13] how many of the 3 places are taken now (cancelled and other times don't count)", () => {
    const rows = [
      slot(),
      slot({ startsAt: new Date(NOW.getTime() - D), endsAt: new Date(NOW.getTime() + H) }),
      slot({ cancelledAt: NOW }),
      slot({ startsAt: new Date(NOW.getTime() + H) }),
      slot({ startsAt: new Date(NOW.getTime() - D), endsAt: NOW }),
    ];
    expect(takenNow(rows, NOW)).toEqual([{ country: "GB", taken: 2 }]);
  });

  it("[IC-2] the places taken are counted per country: the UK always, another while it has a slot running or ahead", () => {
    expect(takenNow([], NOW)).toEqual([{ country: "GB", taken: 0 }]);
    const rows = [
      slot({ country: "PK", startsAt: new Date(NOW.getTime() + H) }),
      slot({ country: "SA" }),
      slot(),
      slot({ country: "SA" }),
      slot(),
      slot(),
      slot({ country: "IN", cancelledAt: NOW }),
    ];
    expect(takenNow(rows, NOW)).toEqual([
      { country: "GB", taken: 3 },
      { country: "SA", taken: 2 },
      { country: "PK", taken: 0 },
    ]);
  });

  it("[IC-2] a row outside the UK shows its country; a UK row doesn't", () => {
    expect(slotRowView(slot({ country: "SA" }), NOW).country).toBe("Saudi Arabia");
    expect(slotRowView(slot(), NOW).country).toBeNull();
  });
});

describe("[P3-13] slot form fields in UK time", () => {
  it("[P3-13] a slot's instants become UK date and time fields and back, across BST", () => {
    const summer = slot({
      startsAt: new Date("2026-07-01T08:00:00Z"),
      endsAt: new Date("2026-07-08T08:00:00Z"),
    });
    expect(slotFields(summer)).toEqual({
      startDate: "2026-07-01",
      startTime: "09:00",
      endDate: "2026-07-08",
      endTime: "09:00",
    });
    expect(windowFromFields(slotFields(summer))).toEqual({
      ok: true,
      startsAt: "2026-07-01T08:00:00.000Z",
      endsAt: "2026-07-08T08:00:00.000Z",
    });
  });

  it("[P3-13] a slot across the October change keeps its UK wall times (25-hour day)", () => {
    const w = windowFromFields({
      startDate: "2026-10-24",
      startTime: "12:00",
      endDate: "2026-10-25",
      endTime: "12:00",
    });
    expect(w).toEqual({
      ok: true,
      startsAt: "2026-10-24T11:00:00.000Z",
      endsAt: "2026-10-25T12:00:00.000Z",
    });
  });

  it("[P3-13] the March gap moves to 02:00 BST; malformed fields name their field", () => {
    expect(
      windowFromFields({
        startDate: "2026-03-29",
        startTime: "01:30",
        endDate: "2026-03-30",
        endTime: "00:00",
      }),
    ).toMatchObject({ ok: true, startsAt: "2026-03-29T01:00:00.000Z" });
    expect(
      windowFromFields({
        startDate: "",
        startTime: "09:00",
        endDate: "2026-12-08",
        endTime: "09:00",
      }),
    ).toEqual({ ok: false, field: "startsAt", message: "Choose a start date and time." });
    expect(
      windowFromFields({
        startDate: "2026-12-08",
        startTime: "09:00",
        endDate: "2026-02-31",
        endTime: "09:00",
      }),
    ).toEqual({ ok: false, field: "endsAt", message: "Choose an end date and time." });
  });

  it("[P3-13] a new booking starts at this UK minute and runs a week", () => {
    expect(bookingDefaults(new Date("2026-12-07T10:00:42Z"))).toEqual({
      startDate: "2026-12-07",
      startTime: "10:00",
      endDate: "2026-12-14",
      endTime: "10:00",
    });
    // Late March: a week later is BST, the wall time stays 10:00.
    expect(bookingDefaults(new Date("2026-03-25T10:00:00Z"))).toMatchObject({
      endDate: "2026-04-01",
      endTime: "10:00",
    });
  });
});
