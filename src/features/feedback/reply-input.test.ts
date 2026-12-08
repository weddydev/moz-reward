import { describe, expect, it } from "vitest";
import { NOTE_MAX } from "@/lib/feedback";
import { replyInput } from "./reply-input";

const ids = {
  shopId: "6f1c2a8e-0b1d-4c55-9a3e-7d2f1e4b5c6a",
  feedbackId: "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d",
};
const bodyError = (body: string) =>
  replyInput.safeParse({ ...ids, body }).error?.issues.find((i) => i.path[0] === "body")?.message;

describe("[P3-14] reply input: the reply form shows plain words, not zod's (P3-A close QA)", () => {
  it("[P3-14] too long, or only spaces: a sentence the shop can act on", () => {
    expect(bodyError("a".repeat(NOTE_MAX + 1))).toBe(
      `Keep your reply to ${String(NOTE_MAX)} characters or fewer.`,
    );
    expect(bodyError("   ")).toBe("Write your reply first.");
  });
  it("[P3-14] at the limit, trimmed: accepted", () => {
    const r = replyInput.safeParse({ ...ids, body: ` ${"a".repeat(NOTE_MAX)} ` });
    expect(r.success).toBe(true);
    expect(r.data?.body).toHaveLength(NOTE_MAX);
  });
  it("[P3-14] still strict: an unknown field is refused", () => {
    expect(replyInput.safeParse({ ...ids, body: "Thanks", extra: 1 }).success).toBe(false);
  });
});
