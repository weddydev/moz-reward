import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { sampleNotificationPayloads } from "@/server/testing/notification-samples";
import {
  buildPushPayload,
  cutGraphemes,
  notificationContent,
  PUSH_FALLBACK_PATH,
  PUSH_PAYLOAD_MAX_BYTES,
  pushTopic,
  safePushPath,
} from "./push-payload";
import { NOTIFICATION_TYPES, type NotificationType } from "./types";

const ORIGIN = "https://moz.test";
const shopId = newId();
const samples = sampleNotificationPayloads(shopId);
const types = Object.keys(NOTIFICATION_TYPES) as NotificationType[];

describe("[P3-07] push payload from the type registry (MUST 12)", () => {
  it.each(types)("%s: title, body, a same-origin path and the id only, ≤ 3,072 bytes", (type) => {
    const id = newId();
    const out = buildPushPayload(
      { id, type, payload: samples[type] },
      { shopName: "Brew & Bloom" },
      ORIGIN,
    );
    expect(out, type).not.toBeNull();
    const msg = JSON.parse(out ?? "{}") as Record<string, unknown>;
    expect(Object.keys(msg).sort()).toEqual(["body", "id", "path", "title", "v"]);
    expect(msg.id).toBe(id);
    expect(String(msg.title).length).toBeGreaterThan(0);
    expect(String(msg.body).length).toBeGreaterThan(0);
    expect(String(msg.path)).toMatch(/^\/(?![/\\])/);
    expect(Buffer.byteLength(out ?? "", "utf8")).toBeLessThanOrEqual(PUSH_PAYLOAD_MAX_BYTES);
  });

  it("feedback_reply is generic and opens the reply in view (C-206)", () => {
    const p = samples.feedback_reply;
    const msg = JSON.parse(
      buildPushPayload(
        { id: newId(), type: "feedback_reply", payload: p },
        { shopName: "Brew & Bloom" },
        ORIGIN,
      ) ?? "{}",
    ) as Record<string, string>;
    expect(msg.body).toBe("Brew & Bloom replied to your feedback.");
    expect(msg.path).toBe(`/shops/${p.shopId}#feedback-${p.feedbackId}`);
  });

  it("[P3-11] a friend's first approved visit names the referral bonus; the referrer's notice names theirs", () => {
    const content = (type: NotificationType, payload: unknown): Record<string, string> =>
      JSON.parse(
        buildPushPayload({ id: newId(), type, payload }, { shopName: "Brew & Bloom" }, ORIGIN) ??
          "{}",
      ) as Record<string, string>;
    expect(
      content("request_approved", { ...samples.request_approved, referralGold: 50 }),
    ).toMatchObject({
      title: "Points added",
      body: "Brew & Bloom added 120 gold, plus 50 gold for joining with a friend's invite.",
    });
    expect(content("request_approved", samples.request_approved).body).toBe(
      "Brew & Bloom added 120 gold.",
    );
    expect(content("referral_bonus", samples.referral_bonus)).toMatchObject({
      title: "Friend bonus",
      body: "A friend you invited made their first visit at Brew & Bloom. You got 50 gold.",
      path: `/shops/${shopId}`,
    });
  });

  it("[P3-12] monthly_recap names the month, never the numbers, and opens Me", () => {
    const msg = JSON.parse(
      buildPushPayload(
        { id: newId(), type: "monthly_recap", payload: { shopId, month: "2026-11" } },
        { shopName: "Brew & Bloom" },
        ORIGIN,
      ) ?? "{}",
    ) as Record<string, string>;
    expect(msg.title).toBe("Your Nov 2026 recap");
    expect(msg.body).toBe("Your visits, gold and favourite shop last month. Tap to see it.");
    expect(msg.path).toBe("/me#recap");
  });

  it("refuses an unknown type or a payload that doesn't match its type (extra fields included)", () => {
    expect(
      buildPushPayload({ id: newId(), type: "nope", payload: {} }, { shopName: null }, ORIGIN),
    ).toBeNull();
    expect(
      buildPushPayload(
        {
          id: newId(),
          type: "private_offer",
          payload: { ...samples.private_offer, email: "canary@example.com" },
        },
        { shopName: null },
        ORIGIN,
      ),
    ).toBeNull();
  });

  it("keeps a long or hostile shop name within the limit, cut by grapheme, without control or bidi characters", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    const zalgo = `Z${"\u0301".repeat(400)}`;
    for (const shopName of [family.repeat(500), zalgo.repeat(20), `Evil\u202Eshop\u0007\u200B`]) {
      const out =
        buildPushPayload(
          { id: newId(), type: "private_offer", payload: samples.private_offer },
          { shopName },
          ORIGIN,
        ) ?? "";
      expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(PUSH_PAYLOAD_MAX_BYTES);
      const msg = JSON.parse(out) as Record<string, string>;
      for (const c of ["\u202E", "\u0007", "\u200B"]) expect(msg.body).not.toContain(c);
      // Never half a family: the cut lands between graphemes.
      if (shopName.startsWith(family)) {
        const count = (c: string) => (msg.body ?? "").split(c).length - 1;
        expect(count("\u{1F468}")).toBe(count("\u{1F466}"));
      }
    }
    expect(cutGraphemes("abcdef", 4)).toBe("abc…");
    expect(cutGraphemes("abc", 4)).toBe("abc");
  });

  it.each([
    ["/offers/1", "/offers/1"],
    ["/shops/1#feedback-2", "/shops/1#feedback-2"],
    ["//evil.example/x", PUSH_FALLBACK_PATH],
    ["/\\evil.example", PUSH_FALLBACK_PATH],
    ["https://evil.example", PUSH_FALLBACK_PATH],
    ["javascript:alert(1)", PUSH_FALLBACK_PATH],
    ["offers/1", PUSH_FALLBACK_PATH],
  ])("path %s → %s", (path, want) => {
    expect(safePushPath(path, ORIGIN)).toBe(want);
  });

  it("the Topic is a hash of the id, ≤ 32 base64url characters", () => {
    const id = newId();
    expect(pushTopic(id)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(pushTopic(id)).toBe(pushTopic(id));
    expect(pushTopic(id)).not.toContain(id.slice(0, 8));
  });
});

describe("[P5-14] a non-UK shop's notices are dated on its own clock", () => {
  const body = (type: NotificationType, payload: Record<string, unknown>, country?: string) =>
    notificationContent(
      { type, payload },
      { shopName: "Karak House", ...(country ? { country } : {}) },
      ORIGIN,
    )?.body;
  const late = "2026-12-23T21:30:00.000Z"; // 00:30 on the 24th in Riyadh

  it("[P5-14] new rewards, gold expiring and a pause on codes", () => {
    const rewards = { shopId, version: 2, rewardsFrom: late };
    expect(body("loyalty_change_notice", rewards, "SA")).toContain("from 24 Dec 2026.");
    const expiring = { shopId, gold: 50, expiresAt: late, daysBefore: 7 };
    expect(body("points_expiry_warning", expiring, "SA")).toContain("expires on 24 Dec 2026.");
    expect(body("redeem_codes_paused", { shopId, until: late }, "IN")).toContain("until 03:00.");
    for (const country of [undefined, "GB"]) {
      expect(body("loyalty_change_notice", rewards, country)).toContain("from 23 Dec 2026.");
      expect(body("points_expiry_warning", expiring, country)).toContain("on 23 Dec 2026.");
      expect(body("redeem_codes_paused", { shopId, until: late }, country)).toContain("21:30.");
    }
  });

  it("[P5-14] a happy hour ends at the shop's own time; the UK keeps the time as set", () => {
    const happy = {
      shopId,
      noticeId: newId(),
      percent: 200,
      until: "17:00",
      endsAt: "2026-07-06T16:00:00.000Z", // 17:00 BST
    };
    expect(body("happy_hour_started", happy, "SA")).toContain("2× gold until 7pm.");
    expect(body("happy_hour_started", happy, "IN")).toContain("2× gold until 9:30pm.");
    expect(body("happy_hour_started", happy, "GB")).toContain("2× gold until 5pm.");
    expect(body("happy_hour_started", happy)).toContain("2× gold until 5pm.");
  });
});
