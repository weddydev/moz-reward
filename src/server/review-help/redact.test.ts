import { describe, expect, it } from "vitest";
import type { MemberId } from "@/lib/brand";
import { redactNote } from "./redact";

const note = (text: string, fullName = "Priya O'Brien"): string =>
  redactNote(text, { fullName, memberId: "KQWXHT" as MemberId });

describe("[P3-02] redaction before a note leaves the server", () => {
  it.each([
    ["email", "write to priya@mail.co.uk please", "write to [private] please"],
    ["handle", "find me @priya_ob there", "find me [private] there"],
    ["spaced phone", "call 0 7 7 0 0 9 0 0 1 2 3 today", "call [private] today"],
    ["phone with +44", "call +44 (0)7700 900-123 today", "call [private] today"],
    ["full-width phone", "call ０７７００９００１２３ today", "call [private] today"],
    [
      "phone split by invisible characters",
      "call 07700\u200b900\u0007123 today",
      "call [private] today",
    ],
    ["postcode", "the one near nw1 7jr was slow", "the one near [private] was slow"],
    ["member ID", "my card k7q-42m failed", "my card [private] failed"],
    ["member ID of letters only", "my card KQWXHT failed", "my card [private] failed"],
    ["own member ID, spaced", "with the kqw xht card", "with the [private] card"],
    ["code after a short word", "it was K7Q 42M there", "it was [private] there"],
    [
      "own name in lower case",
      "i am priya and obrien is my surname",
      "i am [name] and [name] is my surname",
    ],
    ["own name with 's", "Priya's coffee was cold", "[name] coffee was cold"],
    [
      "staff name in mid-sentence",
      "The barista Sarah-Jane was rude",
      "The barista [name] was rude",
    ],
    [
      "staff surname after a title",
      "I spoke to Mr. Jones about it",
      "I spoke to [name]. [name] about it",
    ],
  ])("%s", (_, text, expected) => {
    expect(note(text)).toBe(expected);
  });

  it.each([
    "Waited 25 minutes. Then they got it wrong, and I'm better off at home.",
    "Paid £4.50 for a flat white and £3.20 for a cake on Monday at 5pm",
    "The coffee was AWFUL and I don't recommend it",
    "my 2nd bad visit",
    "at 9am and the tea was cold",
    "WASTED my money",
    "The sign says 3pm-5pm, but I waited 25secs and they shut",
  ])("keeps the customer's own words: %s", (text) => {
    expect(note(text)).toBe(text);
  });

  it.each([
    ["Will Smith", "I will never come back. Will never recommend it"],
    ["May Long", "Long wait, and it may be the LONG queue again"],
  ])("keeps ordinary words that are also the customer's name: %s", (fullName, text) => {
    expect(note(text, fullName)).toBe(text);
    expect(note(`they call me ${fullName}`, fullName)).toBe("they call me [name] [name]");
  });

  it("is at most 500 characters, also when normalising makes the note longer", () => {
    expect(note("\ufdfa".repeat(500)).length).toBeLessThanOrEqual(500);
  });

  it("is empty when only placeholders are left", () => {
    expect(note(" priya, 07700 900123 😀")).toBe("");
  });

  // Best effort (plan §5): the documents say so.
  it("lets a staff name through when it opens a sentence", () => {
    expect(note("Great place. Sarah was kind")).toBe("Great place. Sarah was kind");
  });
});
