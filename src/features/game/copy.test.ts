import { describe, expect, it } from "vitest";
import { type CopyShop, nextLine, overLines, rankLine, startChangedLine, startLine } from "./copy";

const shop = (over: Partial<CopyShop> = {}): CopyShop => ({
  name: "Café Rio",
  offer: { threshold: 20, bonusGold: 10 },
  status: "eligible",
  ...over,
});

describe("[P4-07] Stack the Gold start and game-over copy", () => {
  it("[P4-07] start: what a play earns and the rewarded plays left, before play", () => {
    expect(startLine(shop(), 7)).toBe(
      "Stack 20 bars for +10 gold at Café Rio (once a day) · 7 rewarded plays left today",
    );
    expect(startLine(shop(), 1)).toBe(
      "Stack 20 bars for +10 gold at Café Rio (once a day) · 1 rewarded play left today",
    );
    // A one-bar target reads "1 bar".
    expect(startLine(shop({ offer: { threshold: 1, bonusGold: 5 } }), 7)).toBe(
      "Stack 1 bar for +5 gold at Café Rio (once a day) · 7 rewarded plays left today",
    );
    expect(startLine(shop({ status: "used_up" }), 0)).toBe(
      "Rewarded plays used up today: this one is practice",
    );
    expect(startLine(shop({ status: "earned_today" }), 6)).toBe(
      "Today's bonus at Café Rio is earned: this one is for the board",
    );
    expect(startLine(shop({ status: "staff" }), 6)).toBe(
      "You're on the team at Café Rio: games here are for the board",
    );
    // No reward at the shop: nothing promised.
    expect(startLine(shop({ status: "off", offer: null }), 6)).toBeNull();
    // Practice (no shop): never earns, on no board.
    expect(startLine(null, 6)).toBe("Practice: no rewards and no leaderboard");
  });

  it("[P4-07] game over: the next game's line, one colon at most (P4-B close D10)", () => {
    expect(nextLine(shop(), 6)).toBe(
      "Next game: Stack 20 bars for +10 gold at Café Rio (once a day) · 6 rewarded plays left today",
    );
    expect(nextLine(shop({ status: "earned_today" }), 6)).toBe(
      "Next game is for the board: today's bonus at Café Rio is already earned",
    );
    expect(nextLine(shop({ status: "used_up" }), 0)).toBe(
      "Next game is practice: today's rewarded plays are used up",
    );
    expect(nextLine(shop({ status: "staff" }), 6)).toBe(
      "Next game is for the board: you're on the team at Café Rio",
    );
    expect(nextLine(shop({ status: "off", offer: null }), 6)).toBeNull();
    for (const status of ["eligible", "earned_today", "used_up", "staff"] as const)
      expect((nextLine(shop({ status }), 6) ?? "").split(":").length).toBeLessThanOrEqual(2);
  });

  it("[P4-07] start: the weekly rank (C-306), or how to get one", () => {
    expect(rankLine("Café Rio", true, 3)).toBe("#3 this week at Café Rio");
    expect(rankLine("Café Rio", true, null)).toBe("No score this week at Café Rio yet");
    expect(rankLine("Café Rio", false, null)).toBe("Join the leaderboard to see your rank");
    expect(rankLine(null, true, null)).toBeNull();
  });

  it("[P4-07] game over: the reward outcome, the rank, and one generic line for every refusal", () => {
    const ctx = { shopName: "Café Rio", offer: { threshold: 20, bonusGold: 10 } };
    const scored = (reward: "coming" | "already_today" | "below_threshold" | "practice" | null) =>
      ({ status: "scored", score: 21, best: 30, weeklyRank: 2, reward }) as const;
    expect(overLines({ kind: "answer", answer: scored("coming") }, ctx)).toEqual({
      reward: "+10 gold on its way",
      rank: "#2 this week at Café Rio",
    });
    expect(overLines({ kind: "answer", answer: scored("already_today") }, ctx).reward).toBe(
      "Today's bonus at Café Rio is already earned",
    );
    expect(overLines({ kind: "answer", answer: scored("below_threshold") }, ctx).reward).toBe(
      "Stack 20 bars for +10 gold next time",
    );
    expect(overLines({ kind: "answer", answer: scored("practice") }, ctx).reward).toBeNull();
    expect(overLines({ kind: "answer", answer: scored(null) }, ctx).reward).toBeNull();
    expect(
      overLines({ kind: "answer", answer: { ...scored(null), weeklyRank: null } }, ctx).rank,
    ).toBeNull();
    expect(overLines({ kind: "answer", answer: { status: "unverified" } }, ctx)).toEqual({
      reward: "We couldn't verify this score",
      rank: null,
    });
    expect(overLines({ kind: "answer", answer: { status: "superseded" } }, ctx).reward).toBe(
      "This game was replaced by a newer one",
    );
    expect(overLines({ kind: "sending" }, ctx).reward).toBe("Sending your score…");
    expect(overLines({ kind: "kept" }, ctx).reward).toBe(
      "Your score will be sent when you're back online",
    );
    expect(overLines({ kind: "offline" }, ctx).reward).toBe(
      "Offline practice: this game isn't recorded",
    );
    expect(overLines({ kind: "expired" }, ctx)).toEqual({
      reward: "This game took too long to count",
      rank: null,
    });
    expect(overLines({ kind: "signin" }, ctx)).toEqual({
      reward: "You've been signed out. Sign in again to send this score",
      rank: null,
    });
  });
});

describe("[P4-08] Stack the Gold: a reward the server refuses at start is said (FOLLOWUPS C7)", () => {
  it("[P4-08] expected a rewarded play, the server says otherwise: one line naming why", () => {
    const s = shop();
    expect(startChangedLine(s, "eligible", "earned_today")).toBe(
      "This game is for the board: today's bonus at Café Rio is already earned",
    );
    expect(startChangedLine(s, "eligible", "used_up")).toBe(
      "This game is practice: today's rewarded plays are used up",
    );
    expect(startChangedLine(s, "eligible", "staff")).toBe(
      "This game is for the board: you're on the team at Café Rio",
    );
    expect(startChangedLine(s, "eligible", "off")).toBe(
      "This game is for the board: Café Rio isn't giving game rewards right now",
    );
  });

  it("[P4-08] nothing is said when the answer is what the screen already said", () => {
    const s = shop();
    expect(startChangedLine(s, "eligible", "eligible")).toBeNull();
    expect(startChangedLine(s, "earned_today", "earned_today")).toBeNull();
    // Not expecting a reward: the start screen already said so.
    expect(startChangedLine(s, "staff", "off")).toBeNull();
    expect(startChangedLine(null, "eligible", "practice")).toBeNull();
  });
});
