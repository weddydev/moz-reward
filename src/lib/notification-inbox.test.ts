import { describe, expect, it } from "vitest";
import {
  bellLabel,
  groupInboxRows,
  inboxDayGroup,
  inboxHref,
  inboxShopLine,
  inboxTime,
  parseInboxFilter,
  plainReplyText,
  unreadBadge,
  INBOX_PATH,
  opensInInbox,
} from "./notification-inbox";

describe("[P3-07] notification inbox rules", () => {
  it("[P3-07] the filter is one of the four enums; anything else is All", () => {
    expect(parseInboxFilter("offers")).toBe("offers");
    expect(parseInboxFilter("rewards")).toBe("rewards");
    expect(parseInboxFilter("shops")).toBe("shops");
    for (const v of [
      undefined,
      "",
      "OFFERS",
      "marketing",
      "all",
      ["offers", "shops"],
      "x".repeat(500),
    ])
      expect(parseInboxFilter(v)).toBe(Array.isArray(v) ? "offers" : "all");
  });

  it("[P3-07] hrefs keep the filter, the cursor and the open item; All and no cursor add nothing", () => {
    expect(inboxHref({ filter: "all" })).toBe("/notifications");
    expect(inboxHref({ filter: "offers" })).toBe("/notifications?filter=offers");
    expect(inboxHref({ filter: "shops", before: "abc", id: "1" })).toBe(
      "/notifications?filter=shops&before=abc&id=1",
    );
  });

  it("[P3-07] C-87: the badge says nothing at 0, the number to 99, then 99+; the bell's label counts the news", () => {
    expect(unreadBadge(0)).toBeNull();
    expect(unreadBadge(-3)).toBeNull();
    expect(unreadBadge(1)).toBe("1");
    expect(unreadBadge(99)).toBe("99");
    expect(unreadBadge(100)).toBe("99+");
    expect(bellLabel(0)).toBe("Notifications");
    expect(bellLabel(2)).toBe("Notifications, 2 new");
    expect(bellLabel(1234)).toBe("Notifications, 1,234 new");
  });

  it("[P3-07] reply text is plain: control and bidi characters go, line breaks, emoji joins and Arabic stay", () => {
    expect(plainReplyText("Thanks\u202E evil\u202C!\u0007")).toBe("Thanks evil!");
    expect(plainReplyText("Line one\r\nLine two\tend")).toBe("Line one\nLine two end");
    expect(plainReplyText("Family 👨\u200D👩\u200D👧 visit")).toBe(
      "Family 👨\u200D👩\u200D👧 visit",
    );
    expect(plainReplyText("\u2066شكرا\u2069 <b>x</b>")).toBe("شكرا <b>x</b>");
    expect(plainReplyText("  \u200B  ")).toBe("");
  });

  // 2026: BST from 29 Mar 01:00 UTC to 25 Oct 01:00 UTC.
  it("[P3-07] day groups follow UK calendar days, across both DST changes and midnight", () => {
    const now = new Date("2026-03-30T00:30:00+01:00"); // Monday just after the 23-hour Sunday
    expect(inboxDayGroup(new Date("2026-03-30T00:00:00+01:00"), now)).toBe("Today");
    expect(inboxDayGroup(new Date("2026-03-29T23:59:59+01:00"), now)).toBe("Yesterday");
    expect(inboxDayGroup(new Date("2026-03-29T00:30:00Z"), now)).toBe("Yesterday");
    expect(inboxDayGroup(new Date("2026-03-28T23:59:59Z"), now)).toBe("This week");
    expect(inboxDayGroup(new Date("2026-03-24T12:00:00Z"), now)).toBe("This week");
    expect(inboxDayGroup(new Date("2026-03-23T23:59:59Z"), now)).toBe("Earlier");
    const autumn = new Date("2026-10-26T00:10:00Z"); // Monday after the 25-hour Sunday
    expect(inboxDayGroup(new Date("2026-10-26T00:00:00Z"), autumn)).toBe("Today");
    expect(inboxDayGroup(new Date("2026-10-25T23:59:59Z"), autumn)).toBe("Yesterday");
    expect(inboxDayGroup(new Date("2026-10-24T23:00:00Z"), autumn)).toBe("Yesterday"); // 00:00 BST Sunday
    expect(inboxDayGroup(new Date("2026-10-24T22:59:59Z"), autumn)).toBe("This week");
  });

  it("[P3-07] times: today and yesterday as 24-hour time, this week with the day, older as a date", () => {
    const now = new Date("2026-12-06T09:00:00Z"); // Sunday
    expect(inboxTime(new Date("2026-12-06T08:05:00Z"), now)).toBe("08:05");
    expect(inboxTime(new Date("2026-12-05T17:30:00Z"), now)).toBe("17:30");
    expect(inboxTime(new Date("2026-12-02T18:18:00Z"), now)).toBe("Wed 18:18");
    expect(inboxTime(new Date("2026-11-27T10:00:00Z"), now)).toBe("27 Nov 2026");
  });
});

describe("[P3-07] P3-C close D1: which rows open in the inbox on phones", () => {
  const item = (type: string, path: string) => ({ type, path });
  it("[P3-07] a shop's announcement opens in the inbox (its body is long), linked to an offer or not", () => {
    expect(opensInInbox(item("announcement", "/shops/0193d1c4-0000-7000-8000-000000000000"))).toBe(
      true,
    );
    expect(opensInInbox(item("announcement", "/offers/0193d1c4-0000-7000-8000-000000000001"))).toBe(
      true,
    );
  });
  it("[P3-07] a row with nowhere else to go opens in the inbox; the rest go to their page", () => {
    expect(opensInInbox(item("data_export_ready", INBOX_PATH))).toBe(true);
    expect(
      opensInInbox(item("request_approved", "/shops/0193d1c4-0000-7000-8000-000000000000")),
    ).toBe(false);
    expect(opensInInbox(item("private_offer", "/wallet/offers"))).toBe(false);
  });
});

describe("[P3-14] inbox rows name the shop once (FOLLOWUPS P3-C close D6)", () => {
  it("[P3-14] shows the shop line only when neither the title nor the body already names the shop", () => {
    expect(
      inboxShopLine({ title: "Reward ready", body: "Free coffee", shopName: "Brew & Bloom" }),
    ).toBe("Brew & Bloom");
    expect(
      inboxShopLine({
        title: "New offer at Brew & Bloom",
        body: "20% off",
        shopName: "Brew & Bloom",
      }),
    ).toBeNull();
    // Case and spacing don't hide a repeat.
    expect(
      inboxShopLine({ title: "Offer", body: "From  brew & BLOOM today", shopName: "Brew & Bloom" }),
    ).toBeNull();
    expect(inboxShopLine({ title: "Welcome", body: "Hello", shopName: null })).toBeNull();
    expect(inboxShopLine({ title: "Welcome", body: "Hello", shopName: "   " })).toBeNull();
  });
});

describe("[P5-14] an inbox that mixes shops: each row on its own shop's clock", () => {
  const now = new Date("2026-12-23T22:00:00Z"); // 22:00 in London, 01:00 on the 24th in Riyadh
  const row = (id: string, createdAt: string, country?: string) => ({
    id,
    createdAt,
    ...(country ? { country } : {}),
  });

  it("[P5-14] times and headings follow the shop's country; none, or the UK, reads as before", () => {
    const at = new Date("2026-12-23T20:30:00Z"); // 23:30 on the 23rd in Riyadh
    expect(inboxTime(at, now, "SA")).toBe("23:30");
    expect(inboxDayGroup(at, now, "SA")).toBe("Yesterday");
    const earlier = new Date("2026-12-19T21:30:00Z"); // Saturday in London, Sunday in Riyadh
    expect(inboxTime(earlier, now, "SA")).toBe("Sun 00:30");
    expect(inboxTime(earlier, now, "IN")).toBe("Sun 03:00");
    expect(inboxTime(new Date("2026-12-01T21:30:00Z"), now, "SA")).toBe("2 Dec 2026");
    for (const country of [undefined, "GB"]) {
      expect(inboxTime(at, now, country)).toBe("20:30");
      expect(inboxDayGroup(at, now, country)).toBe("Today");
      expect(inboxTime(earlier, now, country)).toBe("Sat 21:30");
    }
  });

  it("[P5-14] each heading shows once, in order, its rows newest first", () => {
    const groups = groupInboxRows(
      [
        row("uk-new", "2026-12-23T21:00:00Z"),
        row("sa", "2026-12-23T20:30:00Z", "SA"),
        row("uk-old", "2026-12-23T20:00:00Z"),
        row("uk-yesterday", "2026-12-22T20:00:00Z"),
      ],
      now,
    );
    expect(groups.map(([heading, rows]) => [heading, rows.map((r) => r.id)])).toEqual([
      ["Today", ["uk-new", "uk-old"]],
      ["Yesterday", ["sa", "uk-yesterday"]],
    ]);
  });
});
