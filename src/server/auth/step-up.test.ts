import { describe, expect, it } from "vitest";
import { broadcastHash } from "@/lib/broadcast-hash";
import { broadcastDraft } from "@/lib/broadcast-text";
import { type BroadcastStepUpTarget, stepUpTargetId } from "./step-up";

const base = {
  title: "Planned maintenance",
  body: "The app may be slow tonight.",
  when: { kind: "now" },
  showDays: 7,
} as const;

const keyOf = (over: Partial<Record<keyof typeof base, unknown>> = {}): string => {
  const target: BroadcastStepUpTarget = {
    sessionId: "s1",
    userId: "u1",
    purpose: "broadcast",
    broadcastHash: broadcastHash(broadcastDraft.parse({ ...base, ...over })),
  };
  return stepUpTargetId(target);
};

describe("[P4-09] step-up bound to a broadcast's exact content (SHOULD 8)", () => {
  it("[P4-09] broadcastHash: different title/body/when/showDays → different key; same normalised input → same key", () => {
    const key = keyOf();
    expect(key).toMatch(/^broadcast:[0-9a-f]{64}$/);
    expect(keyOf({ title: "Planned maintenance!" })).not.toBe(key);
    expect(keyOf({ body: "The app may be slow tomorrow." })).not.toBe(key);
    expect(keyOf({ when: { kind: "at", day: "2027-01-05", time: "09:30" } })).not.toBe(key);
    expect(keyOf({ showDays: 8 })).not.toBe(key);
    // The same content after normalisation (spaces, a bidi mark, CRLF) is the same grant.
    expect(
      keyOf({ title: "  Planned maintenance\u200E ", body: "The app may be slow tonight.\r\n" }),
    ).toBe(key);
    // Its kind of id never collides with another purpose's.
    expect(
      stepUpTargetId({ sessionId: "s1", userId: "u1", flagId: "x", purpose: "fraud-reverse" }),
    ).toBe("flag:x");
  });
});
