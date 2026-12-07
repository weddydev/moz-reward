import { describe, expect, it } from "vitest";
import { ANNOUNCEMENT_LIMITS as L } from "@/lib/announcements";
import { scheduleAnnouncementInput } from "./input";

const base = {
  shopId: "0F6B0B7E-6B39-4C1B-9C55-3D3E4C2B1A10",
  title: "Open late",
  body: "We're open until 10pm on Friday.",
  offerId: null,
  when: { kind: "now" },
};

describe("[P3-08] scheduleAnnouncementInput (P3-C close security L3)", () => {
  it("strips bidi overrides and control characters from the title and body; line breaks and emoji joiners stay", () => {
    const parsed = scheduleAnnouncementInput.parse({
      ...base,
      title: "Open\u202E late\u0007",
      body: "Line one\r\nLine two \u2066x\u2069 👩\u200D🍳",
    });
    expect(parsed.title).toBe("Open late");
    expect(parsed.body).toBe("Line one\nLine two x 👩\u200D🍳");
  });

  it("a title of only unsafe characters counts as empty", () => {
    const res = scheduleAnnouncementInput.safeParse({ ...base, title: "\u202E\u200B\u0000" });
    expect(res.success).toBe(false);
    expect(res.error?.issues[0]?.message).toBe("Add a title.");
  });

  it("counts code points: an emoji title at the limit passes, one over fails", () => {
    expect(
      scheduleAnnouncementInput.safeParse({ ...base, title: "🍕".repeat(L.title) }).success,
    ).toBe(true);
    const over = scheduleAnnouncementInput.safeParse({ ...base, title: "🍕".repeat(L.title + 1) });
    expect(over.success).toBe(false);
  });

  it("refuses a huge body before counting it (raw length bound)", () => {
    const res = scheduleAnnouncementInput.safeParse({ ...base, body: "a".repeat(1_000_000) });
    expect(res.success).toBe(false);
    expect(res.error?.issues[0]?.message).toBe(`Use ${String(L.body)} characters or fewer.`);
  });
});
