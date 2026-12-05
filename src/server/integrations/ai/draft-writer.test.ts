import { afterEach, describe, expect, it, vi } from "vitest";
import { FEEDBACK_CHIPS, NOTE_MAX } from "@/lib/feedback";
import { DRAFT_MAX_WORDS, draftWriter, FRAGMENTS, writeDraft } from "./draft-writer";

const LABELS = FEEDBACK_CHIPS.map((c) => c.label);
const RATINGS = [1, 2, 3, 4, 5] as const;
const NOTES = ["", "the coffee was cold", "Lovely visit, I'll be back!"];
const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Every subset of the chip list, in list order (2^9 = 512). */
const subsets: readonly (readonly string[])[] = Array.from(
  { length: 1 << LABELS.length },
  (_, mask) => LABELS.filter((_, i) => mask & (1 << i)),
);

/**
 * Takes a draft apart: "N out of 5." first, then the chosen chips' sentences in list order, then the note. Throws
 * on any text that isn't one of those, so a sentence the customer didn't choose or write fails the test.
 */
function parse(
  draft: string,
  chips: readonly string[],
): { stars: string; used: string[]; note: string } {
  const head = /^([1-5]) out of 5\.(?: |$)/.exec(draft);
  if (!head) throw new Error(`no rating first: ${draft}`);
  let rest = draft.slice(head[0].length);
  const used: string[] = [];
  for (const chip of chips) {
    const sentence = FRAGMENTS[chip];
    if (sentence && (rest === sentence || rest.startsWith(`${sentence} `))) {
      used.push(chip);
      rest = rest.slice(sentence.length).trimStart();
    }
  }
  return { stars: head[1] ?? "", used, note: rest };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("[P3-02b] built-in draft writer", () => {
  it("[P3-02b] builds every sentence from a chosen chip, the note or N out of 5, for every chip subset and rating", () => {
    for (const chips of subsets)
      for (const note of NOTES)
        for (const stars of RATINGS) {
          const draft = writeDraft({ stars, chips, note });
          if (chips.length === 0 && !note) {
            expect(draft).toBe("");
            continue;
          }
          const parsed = parse(draft, chips);
          expect(parsed.stars).toBe(String(stars));
          expect(parsed.used).toEqual(chips);
          expect(parsed.note).toBe(note);
          expect(wordCount(draft)).toBeLessThanOrEqual(DRAFT_MAX_WORDS);
          expect(draft.length).toBeLessThanOrEqual(NOTE_MAX);
        }
  });

  it("[P3-02b] drafts for ratings 1 to 5 with the same chips and note differ only in N (COMPLIANCE §1)", () => {
    for (const chips of subsets)
      for (const note of NOTES) {
        const drafts = RATINGS.map((stars) => writeDraft({ stars, chips, note }));
        const shapes = new Set(
          drafts.map((d, i) => d.replace(`${RATINGS[i]} out of 5.`, "N out of 5.")),
        );
        expect(shapes.size).toBe(1);
      }
  });

  it("[P3-02b] has one plain sentence for every chip in the list, low-rating chips as plainly as the rest", () => {
    for (const label of LABELS) expect(FRAGMENTS[label]).toMatch(/^[A-Z][a-z' ]+\.$/);
    expect(FRAGMENTS["Long wait"]).toBe("The wait was long.");
    expect(FRAGMENTS["Order wrong"]).toBe("My order was wrong.");
    expect(FRAGMENTS["Too noisy"]).toBe("It was too noisy.");
  });

  it("[P3-02b] keeps a chip it has no sentence for (a later admin list) as the customer saw it", () => {
    expect(writeDraft({ stars: 2, chips: ["Cold food"], note: "" })).toBe("2 out of 5. Cold food.");
  });

  it("[P3-02b] drops chip sentences, never the note or N, to stay within 60 words", () => {
    const note = Array.from({ length: 50 }, () => "slow").join(" ");
    for (const stars of RATINGS) {
      const draft = writeDraft({ stars, chips: LABELS, note });
      const parsed = parse(draft, LABELS);
      expect(parsed.note).toBe(note);
      expect(parsed.stars).toBe(String(stars));
      expect(wordCount(draft)).toBeLessThanOrEqual(DRAFT_MAX_WORDS);
      // Chips go from the end of the list, so the first chosen ones stay.
      expect(parsed.used).toEqual(LABELS.slice(0, parsed.used.length));
      expect(parsed.used.length).toBeGreaterThan(0);
    }
  });

  it("[P3-02b] returns a note over 60 words unchanged with N, and never cuts a negative ending", () => {
    const note = `${Array.from({ length: 70 }, () => "fine").join(" ")} but the staff were rude and I won't return`;
    for (const stars of RATINGS)
      expect(writeDraft({ stars, chips: ["Long wait"], note })).toBe(`${stars} out of 5. ${note}`);
  });

  it("[P3-02b] stays within the note's 500 characters: N goes before any of the customer's words", () => {
    const note = `${"a".repeat(NOTE_MAX - 6)} worse`;
    expect(note).toHaveLength(NOTE_MAX);
    for (const stars of RATINGS) expect(writeDraft({ stars, chips: LABELS, note })).toBe(note);
    const fits = "b".repeat(NOTE_MAX - "5 out of 5. ".length);
    expect(writeDraft({ stars: 5, chips: LABELS, note: fits })).toBe(`5 out of 5. ${fits}`);
  });

  it("[P3-02b] keeps the note in the customer's words after the filter (links, emails, phones out; names kept)", () => {
    const draft = writeDraft({
      stars: 3,
      chips: [],
      note: "  Priya was lovely, see https://evil.co or call 07700 900123  ",
    });
    expect(draft).toBe("3 out of 5. Priya was lovely, see or call");
    expect(writeDraft({ stars: 3, chips: [], note: "https://evil.co" })).toBe("");
  });

  it("[P3-02b] answers without any network call and costs nothing", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const answer = await draftWriter.draft({ stars: 1, chips: ["Long wait"], note: "cold coffee" });
    expect(answer).toEqual({ text: "1 out of 5. The wait was long. cold coffee", costMicros: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
