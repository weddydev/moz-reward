import { describe, expect, it } from "vitest";
import { boardName, boardWeek, cleanName, rankBoard } from "./board";

/** Invisible characters, built from code points so the source itself holds none (Semgrep bidi rule). */
const ch = (cp: number): string => String.fromCodePoint(cp);
const [NUL, BEL, SHY, ZWSP, ZWJ, RLO, LRI, PDI, BOM] = [
  0x0, 0x7, 0xad, 0x200b, 0x200d, 0x202e, 0x2066, 0x2069, 0xfeff,
].map(ch);

const adult = (fullName: string | null) => ({ fullName, isAdultConfirmed: true, handle: 4_821 });

describe("[P4-07] leaderboard names, ranks and weeks", () => {
  it("[P4-07] 18+ confirmed: first name + initial of the last word; one word → the first name", () => {
    expect(boardName(adult("Sam Taylor"))).toBe("Sam T.");
    expect(boardName(adult("Mary Jane van der Berg"))).toBe("Mary B.");
    expect(boardName(adult("Sam"))).toBe("Sam");
    expect(boardName(adult("  Sam   taylor  "))).toBe("Sam T.");
    expect(boardName(adult("Zoë Łukasz"))).toBe("Zoë Ł.");
  });

  it("[P4-07] not 18+ confirmed: always the handle, never the name", () => {
    expect(boardName({ fullName: "Sam Taylor", isAdultConfirmed: false, handle: 4_821 })).toBe(
      "Stacker 4821",
    );
    expect(boardName({ fullName: null, isAdultConfirmed: false, handle: 1_000 })).toBe(
      "Stacker 1000",
    );
  });

  it("[P4-07] a name that isn't a safe name falls back to the handle: @, digits, one character, empty", () => {
    expect(boardName(adult("sam@example.com"))).toBe("Stacker 4821");
    expect(boardName(adult("Sam 07700900123"))).toBe("Stacker 4821");
    expect(boardName(adult("Agent 47"))).toBe("Stacker 4821");
    expect(boardName(adult("S"))).toBe("Stacker 4821");
    expect(boardName(adult("S Taylor"))).toBe("Stacker 4821");
    expect(boardName(adult(""))).toBe("Stacker 4821");
    expect(boardName(adult("   "))).toBe("Stacker 4821");
    expect(boardName(adult(null))).toBe("Stacker 4821");
    expect(boardName(adult(`${ZWSP}${RLO}`))).toBe("Stacker 4821");
  });

  it("[P4-07] bidi, control and zero-width characters are stripped before anything else", () => {
    expect(cleanName(`Sam${RLO} rolyaT`)).toBe("Sam rolyaT");
    expect(cleanName(`S${ZWSP}am${ZWJ} T${LRI}aylor${PDI}`)).toBe("Sam Taylor");
    expect(cleanName(`Sam${NUL}${BEL} Tay${SHY}lor${BOM}`)).toBe("Sam Taylor");
    expect(cleanName("Sam\n\tTaylor")).toBe("Sam Taylor");
    expect(boardName(adult(`${RLO}Sam${ZWSP} Taylor`))).toBe("Sam T.");
    // A digit hidden behind a zero-width joiner is still a digit.
    expect(boardName(adult(`Sam 0${ZWJ}7`))).toBe("Stacker 4821");
  });

  it("[P4-07] ties share a rank (1, 2, 2, 4), earlier first, then session id; score 0 is not listed", () => {
    const rows = [
      { id: "d", score: 7, submittedAt: 400 },
      { id: "c", score: 9, submittedAt: 300 },
      { id: "b", score: 9, submittedAt: 200 },
      { id: "a", score: 12, submittedAt: 500 },
      { id: "z", score: 0, submittedAt: 100 },
      { id: "e", score: 9, submittedAt: 200 },
    ];
    expect(rankBoard(rows).map((r) => [r.rank, r.id])).toEqual([
      [1, "a"],
      [2, "b"],
      [2, "e"],
      [2, "c"],
      [5, "d"],
    ]);
  });

  it("[P4-07] weekly reset Monday 00:00 UK, both DST weeks, at Sunday 23:59:59 / Monday 00:00:00", () => {
    // Clocks go forward Sun 29 Mar 2026 (BST): Sun 23:59:59 BST = 22:59:59Z, Mon 00:00 BST = 23:00:00Z.
    expect(boardWeek(new Date("2026-03-29T22:59:59Z"))).toBe("2026-03-23");
    expect(boardWeek(new Date("2026-03-29T23:00:00Z"))).toBe("2026-03-30");
    // Clocks go back Sun 25 Oct 2026 (GMT): Sun 23:59:59 GMT = 23:59:59Z, Mon 00:00 GMT = 00:00:00Z.
    expect(boardWeek(new Date("2026-10-25T23:59:59Z"))).toBe("2026-10-19");
    expect(boardWeek(new Date("2026-10-26T00:00:00Z"))).toBe("2026-10-26");
    // A summer week and a winter week.
    expect(boardWeek(new Date("2026-07-12T22:59:59Z"))).toBe("2026-07-06");
    expect(boardWeek(new Date("2026-07-12T23:00:00Z"))).toBe("2026-07-13");
    expect(boardWeek(new Date("2026-12-13T23:59:59Z"))).toBe("2026-12-07");
    expect(boardWeek(new Date("2026-12-14T00:00:00Z"))).toBe("2026-12-14");
  });
});
