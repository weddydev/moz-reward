import { describe, expect, it } from "vitest";
import { NOTE_MAX } from "@/lib/feedback";
import { filterDraft } from "./filter";

const words = (n: number): string => Array.from({ length: n }, () => "slow").join(" ");

describe("[P3-02] what a draft may contain", () => {
  it.each([
    ["URL", "Slow service, see https://evil.co/x?y=1 for more.", "Slow service, see for more."],
    ["bare domain", "Slow service. Visit evil.co/x now", "Slow service. Visit now"],
    ["full-width domain", "Visit evil．co now", "Visit now"],
    ["email", "Write to a.b@shop.co.uk now", "Write to now"],
    ["UK phone number", "Call 020 7946 0958 now", "Call now"],
    ["markup", "<script>alert</script> **Slow** <b>service", "alert Slow service"],
    ["bidi and control characters", "Slow\u202e ser\u0007vice\n\nhere", "Slow service here"],
    ["leftover placeholders", "The barista [name] was rude [private].", "The barista was rude."],
    ["three emojis", "Slow 😀 service 👍🏽 here 🇬🇧", "Slow 😀 service here"],
  ])("%s", (_, text, expected) => {
    expect(filterDraft(text)).toBe(expected);
  });

  it.each(["evil.*co*", "😀 evil.😀co", "evil .co", "evil.<b>co", "evil.07700900123co"])(
    "never joins a link out of what is left: %s",
    (text) => {
      expect(filterDraft(text)).not.toMatch(/\S\.co/);
    },
  );

  it("[P3-02b] keeps every word that is left, however many: the writer keeps the 60-word limit, never the filter", () => {
    const draft = filterDraft(`https://evil.co 😀 👍 🎉 a@b.co 07700 900123 ${words(90)}`);
    expect(draft).toBe(`😀 ${words(90)}`);
  });

  it("always fits the note", () => {
    expect(
      filterDraft(Array.from({ length: 60 }, () => "wonderfully").join(" ")).length,
    ).toBeLessThanOrEqual(NOTE_MAX);
  });

  it("keeps ordinary text, prices included", () => {
    const text = "Paid £4.50 and waited 25 minutes. It wasn't worth it!";
    expect(filterDraft(text)).toBe(text);
  });
});
