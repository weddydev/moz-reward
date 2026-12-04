import { describe, expect, it } from "vitest";
import { reminderDueAt, reminderOwed } from "./reminders";

const at = (iso: string): Date => new Date(iso);

describe("[P3-06] saved-offer reminders", () => {
  it("[P3-06] a shop offer's reminder is due 24 hours before its end", () => {
    const offer = {
      kind: "shop" as const,
      startsAt: at("2026-12-01T10:00:00Z"),
      endsAt: at("2026-12-08T10:00:00Z"),
    };
    expect(reminderDueAt(offer)).toEqual(at("2026-12-07T10:00:00Z"));
  });

  it("[P3-06] a Daily Drop's reminder is due at 17:00 UK time, in winter and summer", () => {
    const drop = (startsAt: string, endsAt: string) => ({
      kind: "daily_drop" as const,
      startsAt: at(startsAt),
      endsAt: at(endsAt),
    });
    expect(reminderDueAt(drop("2026-12-04T09:00:00Z", "2026-12-05T00:00:00Z"))).toEqual(
      at("2026-12-04T17:00:00Z"),
    );
    expect(reminderDueAt(drop("2026-07-04T08:00:00Z", "2026-07-04T23:00:00Z"))).toEqual(
      at("2026-07-04T16:00:00Z"),
    );
  });

  it("[P3-06] a Drop on either clock-change day is still reminded at 17:00 UK time", () => {
    // 28 Mar 2027: clocks go forward (23 h day). 25 Oct 2026: clocks go back (25 h day).
    expect(
      reminderDueAt({
        kind: "daily_drop",
        startsAt: at("2027-03-28T00:30:00Z"),
        endsAt: at("2027-03-28T23:00:00Z"),
      }),
    ).toEqual(at("2027-03-28T16:00:00Z"));
    expect(
      reminderDueAt({
        kind: "daily_drop",
        startsAt: at("2026-10-24T23:30:00Z"),
        endsAt: at("2026-10-26T00:00:00Z"),
      }),
    ).toEqual(at("2026-10-25T17:00:00Z"));
  });

  const offer = {
    kind: "shop" as const,
    startsAt: at("2026-12-01T10:00:00Z"),
    endsAt: at("2026-12-08T10:00:00Z"),
  };
  const savedAt = at("2026-12-02T10:00:00Z");

  it("[P3-06] is owed from its due time until the offer ends", () => {
    const owed = (now: string): boolean => reminderOwed(offer, savedAt, at(now));
    expect(owed("2026-12-07T09:59:59.999Z")).toBe(false);
    expect(owed("2026-12-07T10:00:00Z")).toBe(true);
    expect(owed("2026-12-08T09:59:59.999Z")).toBe(true);
    expect(owed("2026-12-08T10:00:00Z")).toBe(false);
  });

  it("[P3-06] is never owed when the offer was saved at or after its due time", () => {
    const now = at("2026-12-07T12:00:00Z");
    expect(reminderOwed(offer, at("2026-12-07T09:59:59.999Z"), now)).toBe(true);
    expect(reminderOwed(offer, at("2026-12-07T10:00:00Z"), now)).toBe(false);
  });
});
