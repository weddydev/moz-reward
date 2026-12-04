import { describe, expect, it } from "vitest";
import { CUSTOMER_SEGMENTS } from "../customers";
import { addLondonDays } from "../time";
import {
  checkLiveEnd,
  checkShopOfferWindow,
  codePoints,
  dropDay,
  dropEndsAt,
  OFFER_LIMITS,
  OFFER_MESSAGES,
  OFFER_SEGMENTS,
  offerPhase,
  repostSource,
} from "./rules";

const at = (iso: string): Date => new Date(iso);
const MIN = 60_000;

describe("[P3-04] offer fields", () => {
  it("[P3-04] segment audiences are exactly P2-03's segment builders minus 'all' (no rating segment exists)", () => {
    expect([...OFFER_SEGMENTS]).toEqual(CUSTOMER_SEGMENTS.filter((s) => s !== "all"));
    for (const s of OFFER_SEGMENTS) expect(s).not.toMatch(/star|rating|review|feedback/i);
  });

  it("[P3-04] lengths count code points, as Postgres char_length does (an emoji is one)", () => {
    expect(codePoints("Café")).toBe(4);
    expect(codePoints("🎉🎉")).toBe(2);
    expect(OFFER_LIMITS).toMatchObject({ title: 60, description: 300, terms: 500 });
  });
});

describe("[P3-04] shop offer validity: 1–30 London calendar days", () => {
  const now = at("2027-02-10T09:00:00Z");

  it("[P3-04] 'now' starts at the server clock; 1 day and 30 days are both allowed", () => {
    const one = checkShopOfferWindow({ start: "now", end: addLondonDays(now, 1), now });
    expect(one).toEqual({ ok: true, startsAt: now, endsAt: addLondonDays(now, 1) });
    const thirty = checkShopOfferWindow({ start: "now", end: addLondonDays(now, 30), now });
    expect(thirty.ok).toBe(true);
  });

  it("[P3-04] under a day and 30 days + 1 minute are refused", () => {
    const short = checkShopOfferWindow({
      start: "now",
      end: new Date(addLondonDays(now, 1).getTime() - MIN),
      now,
    });
    expect(short).toEqual({ ok: false, field: "endsAt", message: OFFER_MESSAGES.tooShort });
    const long = checkShopOfferWindow({
      start: "now",
      end: new Date(addLondonDays(now, 30).getTime() + MIN),
      now,
    });
    expect(long).toEqual({ ok: false, field: "endsAt", message: OFFER_MESSAGES.tooLong });
  });

  it("[P3-04] a start in the past is refused; a later start is measured from itself", () => {
    const past = checkShopOfferWindow({
      start: new Date(now.getTime() - MIN),
      end: addLondonDays(now, 2),
      now,
    });
    expect(past).toEqual({ ok: false, field: "startsAt", message: OFFER_MESSAGES.startPast });
    const later = at("2027-02-15T10:00:00Z");
    expect(checkShopOfferWindow({ start: later, end: addLondonDays(later, 30), now }).ok).toBe(
      true,
    );
  });

  it.each([
    ["spring 2026 (23 h day)", "2026-03-15T12:00:00Z", "2026-03-01T12:00:00Z"],
    ["autumn 2026 (25 h day)", "2026-10-10T11:00:00Z", "2026-10-01T11:00:00Z"],
    ["spring 2027", "2027-03-20T12:00:00Z", "2027-03-01T12:00:00Z"],
    ["autumn 2027", "2027-10-20T11:00:00Z", "2027-10-10T11:00:00Z"],
  ])(
    "[P3-04] 30 days across the %s clock change is allowed at the same wall time; +1 min refused",
    (_label, startIso, nowIso) => {
      const start = at(startIso);
      const end = addLondonDays(start, 30);
      expect(Math.abs(end.getTime() - start.getTime() - 30 * 24 * 60 * MIN)).toBe(60 * MIN);
      expect(checkShopOfferWindow({ start, end, now: at(nowIso) }).ok).toBe(true);
      const over = checkShopOfferWindow({
        start,
        end: new Date(end.getTime() + MIN),
        now: at(nowIso),
      });
      expect(over.ok).toBe(false);
    },
  );

  it("[P3-04] a 1-day offer across the spring change is 23 hours and still allowed", () => {
    const start = at("2027-03-27T12:00:00Z"); // Sat 12:00 GMT
    const end = addLondonDays(start, 1); // Sun 12:00 BST
    expect(end.getTime() - start.getTime()).toBe(23 * 60 * MIN);
    expect(checkShopOfferWindow({ start, end, now: at("2027-03-27T08:00:00Z") }).ok).toBe(true);
  });

  it("[P3-04] a live offer's end may move within the window but never to now or before", () => {
    const start = at("2027-02-01T09:00:00Z");
    expect(checkLiveEnd({ startsAt: start, end: addLondonDays(start, 20), now })).toBeNull();
    expect(checkLiveEnd({ startsAt: start, end: now, now })).toBe(OFFER_MESSAGES.endPast);
    expect(checkLiveEnd({ startsAt: start, end: addLondonDays(start, 31), now })).toBe(
      OFFER_MESSAGES.tooLong,
    );
  });
});

describe("[P3-04] Daily Drop day (UK date of the publish)", () => {
  it.each([
    ["23:59:59 GMT", "2027-01-15T23:59:59Z", "2027-01-15", "2027-01-16T00:00:00Z"],
    ["00:00:00 GMT", "2027-01-16T00:00:00Z", "2027-01-16", "2027-01-17T00:00:00Z"],
    ["23:59:59 BST", "2027-06-15T22:59:59Z", "2027-06-15", "2027-06-15T23:00:00Z"],
    ["00:00:00 BST", "2027-06-15T23:00:00Z", "2027-06-16", "2027-06-16T23:00:00Z"],
    // Spring change day (Sun 28 Mar 2027, 23 h): a Drop at 00:00 GMT runs to 00:00 BST next day.
    ["spring day 00:00", "2027-03-28T00:00:00Z", "2027-03-28", "2027-03-28T23:00:00Z"],
    ["spring day 23:59:59", "2027-03-28T22:59:59Z", "2027-03-28", "2027-03-28T23:00:00Z"],
    // Autumn change day (Sun 31 Oct 2027, 25 h): starts in BST, ends at 00:00 GMT.
    ["autumn day 00:00", "2027-10-30T23:00:00Z", "2027-10-31", "2027-11-01T00:00:00Z"],
    ["autumn day 23:59:59", "2027-10-31T23:59:59Z", "2027-10-31", "2027-11-01T00:00:00Z"],
    ["autumn 2026 day", "2026-10-25T12:00:00Z", "2026-10-25", "2026-10-26T00:00:00Z"],
    ["spring 2026 day", "2026-03-29T12:00:00Z", "2026-03-29", "2026-03-29T23:00:00Z"],
  ])(
    "[P3-04] a Drop published at %s belongs to its UK date and ends at the next UK midnight",
    (_l, nowIso, day, endIso) => {
      expect(dropDay(at(nowIso))).toBe(day);
      expect(dropEndsAt(at(nowIso)).toISOString()).toBe(at(endIso).toISOString());
    },
  );
});

describe("[P3-04] offer phase (natural expiry is derived, not stored)", () => {
  const o = {
    status: "live" as const,
    startsAt: at("2027-02-10T09:00:00Z"),
    endsAt: at("2027-02-12T09:00:00Z"),
  };
  it("[P3-04] scheduled before the start, running inside, ended at the end instant (exclusive)", () => {
    expect(offerPhase(o, at("2027-02-10T08:59:59Z"))).toBe("scheduled");
    expect(offerPhase(o, at("2027-02-10T09:00:00Z"))).toBe("running");
    expect(offerPhase(o, at("2027-02-12T08:59:59Z"))).toBe("running");
    expect(offerPhase(o, at("2027-02-12T09:00:00Z"))).toBe("ended");
  });
  it("[P3-04] stored states win: draft, ended early, removed", () => {
    expect(offerPhase({ ...o, status: "draft" }, at("2027-02-11T00:00:00Z"))).toBe("draft");
    expect(offerPhase({ ...o, status: "ended" }, at("2027-02-11T00:00:00Z"))).toBe("ended");
    expect(offerPhase({ ...o, status: "removed" }, at("2027-02-11T00:00:00Z"))).toBe("removed");
  });
});

describe("[P3-04] Re-post: yesterday's Drop when today has none", () => {
  const now = at("2027-02-10T09:00:00Z");
  const drop = (id: string, localDate: string | null, status = "live" as const) => ({
    id,
    localDate,
    status,
  });

  it("[P3-04] hidden when yesterday had no Drop", () => {
    expect(repostSource([drop("a", "2027-02-08")], now)).toBeNull();
    expect(repostSource([], now)).toBeNull();
  });
  it("[P3-04] yesterday's Drop (live or ended) is the source", () => {
    expect(repostSource([drop("a", "2027-02-09")], now)?.id).toBe("a");
    expect(repostSource([drop("a", "2027-02-09", "ended" as never)], now)?.id).toBe("a");
  });
  it("[P3-04] hidden once today has a Drop, and never from a removed or draft one", () => {
    expect(repostSource([drop("a", "2027-02-09"), drop("b", "2027-02-10")], now)).toBeNull();
    expect(repostSource([drop("a", "2027-02-09", "removed" as never)], now)).toBeNull();
    expect(repostSource([drop("a", null, "draft" as never)], now)).toBeNull();
  });
  it("[P3-04] the UK day decides at midnight (00:00:30 UK is already the next day)", () => {
    expect(repostSource([drop("a", "2027-02-09")], at("2027-02-10T00:00:30Z"))?.id).toBe("a");
    expect(repostSource([drop("a", "2027-02-09")], at("2027-02-09T23:59:59Z"))).toBeNull();
  });
});
