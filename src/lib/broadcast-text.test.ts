import { describe, expect, it } from "vitest";
import {
  BROADCAST_MESSAGES,
  broadcastDraft,
  broadcastPushBody,
  canonicalBroadcast,
  linkLike,
  plainBroadcastBody,
  plainBroadcastTitle,
} from "./broadcast-text";

describe("[P4-09] linkLike: no links, web addresses, emails or phone numbers (MUST 7)", () => {
  it.each([
    "See https://moz.example for more",
    "http://x.y",
    "Go to www.example.com",
    "Visit WWW.example",
    "moz.co.uk has news",
    "Read more at example.shop",
    "Write to help@moz.example",
    "Call +44 7700 900123",
    "Call 07700900123 today",
    "Ring 07700 900 123",
    "Call (020) 7946-0018",
    "ｗｗｗ．example．com",
    "Open ftp://files.example",
    "münchen.de",
  ])("[P4-09] refuses %j", (text) => {
    expect(linkLike(text)).toBe(true);
  });

  it.each([
    "Planned maintenance tonight",
    "Bring a friend, e.g. a neighbour, i.e. anyone.",
    "Open from 5pm to 11pm",
    "Prices from £5 and £5.50",
    "From 10:00 to 17:00 on 12 Dec",
    "Version 2.15 is live",
    "Approvals still work at 9 a.m.",
    "Rewards up to 1,000 gold",
  ])("[P4-09] allows %j", (text) => {
    expect(linkLike(text)).toBe(false);
  });
});

describe("[P4-09] broadcast text: plain, normalised (decision 7)", () => {
  it("[P4-09] the body keeps line breaks; control and bidi characters go; the title is one line", () => {
    expect(plainBroadcastBody("  Hi\r\nthere\u202E\u0007\tall  ")).toBe("Hi\nthere all");
    expect(plainBroadcastTitle("Two\nlines\u2066")).toBe("Two lines");
    // NFC: a combining accent becomes the composed letter (as the database compares).
    expect(plainBroadcastTitle("Cafe\u0301")).toBe("Café");
  });

  it("[P4-09] the draft refuses empty, too long and link-like text, and a banner outside 1–14 days", () => {
    const ok = { title: "Hello", body: "Body", when: { kind: "now" }, showDays: 7 } as const;
    expect(broadcastDraft.safeParse(ok).success).toBe(true);
    const message = (over: object) =>
      broadcastDraft.safeParse({ ...ok, ...over }).error?.issues[0]?.message;
    expect(message({ title: " \u202E " })).toBe(BROADCAST_MESSAGES.titleMissing);
    expect(message({ body: "" })).toBe(BROADCAST_MESSAGES.bodyMissing);
    expect(message({ title: "x".repeat(61) })).toBe(BROADCAST_MESSAGES.tooLong(60));
    expect(message({ body: "y".repeat(301) })).toBe(BROADCAST_MESSAGES.tooLong(300));
    expect(message({ body: "See www.example.com" })).toBe(BROADCAST_MESSAGES.link);
    expect(message({ showDays: 0 })).toBe(BROADCAST_MESSAGES.showDays);
    expect(message({ showDays: 15 })).toBe(BROADCAST_MESSAGES.showDays);
    expect(message({ showDays: 2.5 })).toBe(BROADCAST_MESSAGES.showDays);
    expect(broadcastDraft.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    // 60 emoji count as 60 characters (code points), as the database counts them.
    expect(broadcastDraft.safeParse({ ...ok, title: "🎉".repeat(60) }).success).toBe(true);
  });

  it("[P4-09] <script> stays as text (rendered escaped; never HTML)", () => {
    const parsed = broadcastDraft.parse({
      title: "<script>window.__xss=1</script>",
      body: "<b>bold</b>",
      when: { kind: "now" },
      showDays: 1,
    });
    expect(parsed.title).toBe("<script>window.__xss=1</script>");
    expect(parsed.body).toBe("<b>bold</b>");
  });

  it("[P4-09] the canonical form is over the normalised values; when = now or { day, time }", () => {
    const a = broadcastDraft.parse({
      title: " Hello ",
      body: "Body\r\n",
      when: { kind: "now" },
      showDays: 7,
    });
    const b = broadcastDraft.parse({
      title: "Hello",
      body: "Body",
      when: { kind: "now" },
      showDays: 7,
    });
    expect(canonicalBroadcast(a)).toBe(canonicalBroadcast(b));
    expect(canonicalBroadcast(a)).toBe(JSON.stringify(["Hello", "Body", "now", 7]));
    const at = broadcastDraft.parse({
      title: "Hello",
      body: "Body",
      when: { kind: "at", day: "2027-01-05", time: "09:30" },
      showDays: 7,
    });
    expect(canonicalBroadcast(at)).toBe(
      JSON.stringify(["Hello", "Body", { day: "2027-01-05", time: "09:30" }, 7]),
    );
  });

  it("[P4-09] the push body is the first line, cut to 120 characters", () => {
    expect(broadcastPushBody("\nFirst line\nSecond")).toBe("First line");
    const long = broadcastPushBody("a".repeat(200));
    expect(Array.from(long)).toHaveLength(120);
    expect(long.endsWith("…")).toBe(true);
  });
});
