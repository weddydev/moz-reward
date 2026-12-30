// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KEPT_MAX_AGE_MS, pendingKey } from "@/lib/game/pending";
import type { GameResult, GameStart } from "./types";

const actions = vi.hoisted(() => ({
  startGameAction: vi.fn(),
  submitGameScoreAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("@/lib/sound", () => ({ play: () => true, holdSoundBuild: () => () => undefined }));
vi.mock("@/lib/haptics", () => ({ haptic: () => false }));
const fx = vi.hoisted(() => ({ burst: vi.fn(() => 0) }));
vi.mock("@/lib/motion/fx", () => fx);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/game",
}));
vi.mock("@/components/motion/TransitionLink", () => ({
  TransitionLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// The engine stands in as a button that ends the game with a known result.
const game = vi.hoisted(() => ({ seeds: [] as number[], wide: false }));
vi.mock("next/dynamic", () => ({
  default: () =>
    function FakeGame({
      seed,
      onOver,
      height,
      over,
    }: {
      seed: number;
      onOver: (r: GameResult) => void;
      height?: number;
      over?: boolean;
    }) {
      // The md-up still (StackStill) comes through the same loader: it is the one with a height.
      if (height !== undefined) {
        return <i data-testid="fake-still" data-bars={height} data-over={String(over ?? false)} />;
      }
      game.seeds.push(seed);
      return (
        <button
          type="button"
          data-testid="fake-over"
          onClick={() => {
            onOver({
              score: 21,
              perfects: 3,
              durationMs: 9_000,
              drops: 22,
              seed,
              dropTimes: [400, 500],
            });
          }}
        >
          end
        </button>
      );
    },
}));

const { GamePage } = await import("./GamePage");

const USER = "5a0d3c8e-1111-4c39-9a51-6f1f2b0e7c11";
const CAFE = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const SESSION = "7c1d2e3f-2222-4c39-9a51-6f1f2b0e7c11";

const startData = (
  over: Partial<GameStart> = {},
  shop: Partial<GameStart["shops"][0]> = {},
): GameStart => ({
  best: 12,
  optedIn: true,
  playsLeftToday: 7,
  shops: [
    {
      shopId: CAFE,
      name: "Café Rio",
      logoUrl: null,
      offer: { threshold: 20, bonusGold: 10 },
      status: "eligible",
      weeklyRank: 3,
      ...shop,
    },
  ],
  ...over,
});

const started = {
  sessionId: SESSION,
  seed: 4242,
  eligible: true,
  reason: "eligible",
  playsLeftToday: 6,
  threshold: 20,
  bonusGold: 10,
};

beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: game.wide && query.includes("min-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});
beforeEach(() => {
  fx.burst.mockClear();
  actions.startGameAction.mockReset();
  actions.submitGameScoreAction.mockReset();
  game.seeds = [];
  game.wide = false;
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};

const pickCafe = async (): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Café Rio/ }));
  });
};
const playAndEnd = async (): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByTestId("game-play"));
  });
  await flush();
  await act(async () => {
    fireEvent.click(screen.getByTestId("fake-over"));
  });
  await flush();
};

describe("[P4-07] Stack the Gold start screen and game over", () => {
  it("[P4-07] start screen: reward line with plays left and the weekly rank (C-306) for the picked shop", async () => {
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    expect(screen.getByTestId("game-reward").textContent).toBe(
      "Practice: no rewards and no leaderboard",
    );
    expect(screen.queryByTestId("game-rank")).toBeNull();
    await pickCafe();
    expect(screen.getByTestId("game-reward").textContent).toBe(
      "Stack 20 bars for +10 gold at Café Rio (once a day) · 7 rewarded plays left today",
    );
    expect(screen.getByTestId("game-rank").textContent).toBe("#3 this week at Café Rio");
    expect(screen.getByTestId("game-board-link").getAttribute("href")).toBe(
      `/game/leaderboard?shop=${CAFE}`,
    );
    // The best kept with the account shows before this device has one.
    expect(screen.getByTestId("game-best").textContent).toContain("12");
  });

  it("[P4-07] start screen: no rank when not on the board; plays used up says practice before play", async () => {
    render(
      <GamePage
        userId={USER}
        start={startData(
          { optedIn: false, playsLeftToday: 0 },
          { status: "used_up", weeklyRank: null },
        )}
        testHook={false}
      />,
    );
    await pickCafe();
    expect(screen.getByTestId("game-rank").textContent).toBe(
      "Join the leaderboard to see your rank",
    );
    expect(screen.getByTestId("game-reward").textContent).toBe(
      "Rewarded plays used up today: this one is practice",
    );
  });

  it("[P4-08] the server refuses the reward the screen showed: the game starts and the reason is said (C7)", async () => {
    actions.startGameAction.mockResolvedValue({
      ok: true,
      data: {
        ...started,
        eligible: false,
        reason: "earned_today",
        threshold: null,
        bonusGold: null,
      },
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-play"));
    });
    await flush();
    expect(game.seeds[0]).toBe(4242);
    expect(screen.getByTestId("game-live").textContent).toBe(
      "This game is for the board: today's bonus at Café Rio is already earned",
    );
  });

  it("[P4-08] a rewarded start as the screen said: nothing extra is announced (C7)", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-play"));
    });
    await flush();
    expect(screen.getByTestId("game-live").textContent).toBe("");
  });

  it("[P4-07] a rewarded play over the threshold: the server's seed, the score sent, '+10 gold on its way', the rank", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({
      ok: true,
      data: { status: "scored", score: 21, best: 21, weeklyRank: 2, reward: "coming" },
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(actions.startGameAction).toHaveBeenCalledWith({ shopId: CAFE });
    expect(game.seeds[0]).toBe(4242);
    expect(actions.submitGameScoreAction).toHaveBeenCalledWith({
      sessionId: SESSION,
      seed: 4242,
      score: 21,
      drops: [400, 500],
    });
    expect(screen.getByTestId("game-reward").textContent).toBe("+10 gold on its way");
    expect(screen.getByTestId("game-rank").textContent).toBe("#2 this week at Café Rio");
    // Answered: nothing kept on the device.
    expect(window.localStorage.getItem(pendingKey(USER))).toBeNull();
  });

  it("[P4-07] game over reward lines: below the threshold, already earned today, and none for practice", async () => {
    for (const [reward, line] of [
      ["below_threshold", "Stack 20 bars for +10 gold next time"],
      ["already_today", "Today's bonus at Café Rio is already earned"],
      [null, ""],
    ] as const) {
      actions.startGameAction.mockResolvedValue({ ok: true, data: started });
      actions.submitGameScoreAction.mockResolvedValue({
        ok: true,
        data: { status: "scored", score: 21, best: 21, weeklyRank: null, reward },
      });
      render(<GamePage userId={USER} start={startData()} testHook={false} />);
      await pickCafe();
      await playAndEnd();
      expect(screen.getByTestId("game-reward").textContent).toBe(line);
      cleanup();
    }
  });

  it("[P4-07] a refused score reads only 'We couldn't verify this score'", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({ ok: true, data: { status: "unverified" } });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-reward").textContent).toBe("We couldn't verify this score");
    expect(screen.queryByTestId("game-rank")).toBeNull();
  });

  it("[P4-07] game over says what the next game earns before Play again: the board once today's bonus is on its way", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({
      ok: true,
      data: { status: "scored", score: 21, best: 21, weeklyRank: 2, reward: "coming" },
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-next").textContent).toBe(
      "Next game is for the board: today's bonus at Café Rio is already earned",
    );
  });

  it("[P4-07] below the threshold, the next game's line counts the play just used", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({
      ok: true,
      data: { status: "scored", score: 21, best: 21, weeklyRank: 2, reward: "below_threshold" },
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-next").textContent).toBe(
      "Next game: Stack 20 bars for +10 gold at Café Rio (once a day) · 6 rewarded plays left today",
    );
  });

  it("[P4-07] offline start: a local practice game, not sent", async () => {
    actions.startGameAction.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(game.seeds).toHaveLength(1);
    expect(actions.submitGameScoreAction).not.toHaveBeenCalled();
    expect(screen.getByTestId("game-reward").textContent).toBe(
      "Offline practice: this game isn't recorded",
    );
  });

  it("[P4-07] a score that couldn't be sent is kept, sent on the next online moment, and before the next start", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-reward").textContent).toBe(
      "Your score will be sent when you're back online",
    );
    expect(JSON.parse(window.localStorage.getItem(pendingKey(USER)) ?? "null")).toMatchObject({
      sessionId: SESSION,
      score: 21,
    });
    // Back online: sent once, answered, dropped, and the game-over line updates.
    actions.submitGameScoreAction.mockResolvedValueOnce({
      ok: true,
      data: { status: "scored", score: 21, best: 21, weeklyRank: 2, reward: "coming" },
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await flush();
    expect(actions.submitGameScoreAction).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(pendingKey(USER))).toBeNull();
    expect(screen.getByTestId("game-reward").textContent).toBe("+10 gold on its way");
  });

  it("[P4-07] a kept score is sent before the next start asks for a new session", async () => {
    const wire = { sessionId: SESSION, seed: 1, score: 4, drops: [400] };
    const kept = { ...wire, startedAt: Date.now() - 60_000 };
    window.localStorage.setItem(pendingKey(USER), JSON.stringify(kept));
    const order: string[] = [];
    actions.submitGameScoreAction.mockImplementation(async () => {
      order.push("submit");
      return {
        ok: true,
        data: { status: "scored", score: 4, best: 12, weeklyRank: null, reward: null },
      };
    });
    actions.startGameAction.mockImplementation(async () => {
      order.push("start");
      return { ok: true, data: { ...started, sessionId: "8d2e3f40-3333-4c39-9a51-6f1f2b0e7c11" } };
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-play"));
    });
    await flush();
    expect(order).toEqual(["submit", "start"]);
    expect(actions.submitGameScoreAction).toHaveBeenCalledWith(wire); // the device's start time stays here
    expect(window.localStorage.getItem(pendingKey(USER))).toBeNull();
  });

  it("[P4-07] a game over more than the age limit after its start reads 'too long to count' and is neither sent nor kept (P4-B close C1)", async () => {
    let now = Date.UTC(2026, 11, 10, 12, 0, 0);
    vi.spyOn(Date, "now").mockImplementation(() => now);
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-play"));
    });
    await flush();
    now += KEPT_MAX_AGE_MS + 1;
    await act(async () => {
      fireEvent.click(screen.getByTestId("fake-over"));
    });
    await flush();
    expect(actions.submitGameScoreAction).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(pendingKey(USER))).toBeNull();
    expect(screen.getByTestId("game-reward").textContent).toBe("This game took too long to count");
  });

  it("[P4-07] a kept score too old to count is dropped at the next start, never sent (P4-B close C1)", async () => {
    const kept = { sessionId: SESSION, seed: 1, score: 4, drops: [400] };
    window.localStorage.setItem(
      pendingKey(USER),
      JSON.stringify({ ...kept, startedAt: Date.now() - KEPT_MAX_AGE_MS - 1_000 }),
    );
    actions.startGameAction.mockResolvedValue({
      ok: true,
      data: { ...started, sessionId: "8d2e3f40-3333-4c39-9a51-6f1f2b0e7c11" },
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-play"));
    });
    await flush();
    expect(actions.submitGameScoreAction).not.toHaveBeenCalled();
    expect(actions.startGameAction).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(pendingKey(USER))).toBeNull();
  });

  it("[P4-07] Play again while the score is still on its way waits for that send, never sends it twice (P4-B close C9)", async () => {
    let answer: (v: unknown) => void = () => undefined;
    actions.submitGameScoreAction.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-reward").textContent).toBe("Sending your score…");
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-again"));
    });
    await flush();
    expect(actions.submitGameScoreAction).toHaveBeenCalledTimes(1);
    expect(actions.startGameAction).toHaveBeenCalledTimes(1); // the first Play only: Play again waits
    await act(async () => {
      answer({
        ok: true,
        data: { status: "scored", score: 21, best: 21, weeklyRank: 2, reward: "coming" },
      });
    });
    await flush();
    expect(actions.submitGameScoreAction).toHaveBeenCalledTimes(1);
    expect(actions.startGameAction).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(pendingKey(USER))).toBeNull();
  });

  it("[P4-07] a double tap on Play again starts one game and shows the button loading (P4-B close C5)", async () => {
    actions.submitGameScoreAction.mockResolvedValue({
      ok: true,
      data: { status: "scored", score: 21, best: 21, weeklyRank: 2, reward: "below_threshold" },
    });
    let release: (v: unknown) => void = () => undefined;
    actions.startGameAction
      .mockResolvedValueOnce({ ok: true, data: started })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    await act(async () => {
      fireEvent.click(screen.getByTestId("game-again"));
      fireEvent.click(screen.getByTestId("game-again"));
    });
    await flush();
    expect(actions.startGameAction).toHaveBeenCalledTimes(2); // the first Play and one Play again
    expect(screen.getByTestId("game-again").getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      release({ ok: true, data: started });
    });
    await flush();
    expect(actions.startGameAction).toHaveBeenCalledTimes(2);
  });

  it("[P4-07] signed out before the score was sent: a sign-in line, the score kept, no next-game line (P4-B close Q4)", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
    });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-reward").textContent).toBe(
      "You've been signed out. Sign in again to send this score",
    );
    expect(screen.queryByTestId("game-next")).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(pendingKey(USER)) ?? "null")).toMatchObject({
      sessionId: SESSION,
      score: 21,
    });
  });
});

describe("[P5-05] the start screen links the Game Rules (C-310)", () => {
  it("[P5-05] a 'Game Rules' link to the Game Rules page in the page's header, outside the start panel, for practice and for a shop", async () => {
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    const link = screen.getByRole("link", { name: "Game Rules" });
    expect(link.getAttribute("href")).toBe("/legal/game-rules");
    // Not in the thumb-reach panel (P4-06/P4-07 checks measure every control in it); no extra line in it either.
    expect(screen.getByTestId("game-start").contains(link)).toBe(false);
    expect(screen.queryByTestId("game-rules")).toBeNull();
    await pickCafe();
    expect(screen.getByTestId("game-rules-link").getAttribute("href")).toBe("/legal/game-rules");
  });
});

describe("[P4-06] game over arrives (P4-B close D5, Q5, Q3)", () => {
  it("[P4-06] focus moves to the result heading, not a button and not the page", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({ ok: true, data: { status: "unverified" } });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    const heading = screen.getByTestId("game-over-heading");
    expect(heading.tagName).toBe("H2");
    expect(document.activeElement).toBe(heading);
    expect(heading.textContent).toBe("Game over. You played for Café Rio.");
  });

  it("[P4-06] a new best gets one burst; the score counts up and a tap on the panel ends the entrance at once", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({ ok: true, data: { status: "unverified" } });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await playAndEnd();
    // 21 beats the account's 12: a new best.
    expect(screen.getByTestId("game-best").textContent).toBe("A new best!");
    await vi.waitFor(
      () => {
        expect(fx.burst).toHaveBeenCalledTimes(1);
      },
      { timeout: 2_000 },
    );
    const panel = screen.getByTestId("game-over");
    expect(panel.hasAttribute("data-entered")).toBe(false);
    act(() => {
      fireEvent.pointerDown(panel);
    });
    expect(panel.hasAttribute("data-entered")).toBe(true);
    const digits = screen.getByTestId("game-final").querySelector("span");
    expect(digits?.textContent).toBe("21");
    // The whole score is said once, never mid-count.
    expect(screen.getByTestId("game-final").querySelector(".sr-only")?.textContent).toBe(
      "21 bars stacked",
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(fx.burst).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] from md up the picture is the finished stack: a bar per point on the first, none still sliding", async () => {
    game.wide = true;
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    expect(screen.getByTestId("fake-still").dataset["over"]).toBe("false");
    await playAndEnd();
    const still = within(screen.getByTestId("game-over")).getByTestId("fake-still");
    expect(still.dataset).toMatchObject({ bars: "22", over: "true" });
  });

  it("[P4-06] no burst without a new best", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({ ok: true, data: { status: "unverified" } });
    render(<GamePage userId={USER} start={startData({ best: 30 })} testHook={false} />);
    await playAndEnd();
    expect(screen.getByTestId("game-best").textContent).toBe("Your best: 30");
    await new Promise((r) => setTimeout(r, 900));
    expect(fx.burst).not.toHaveBeenCalled();
  });

  it("[P4-06] game over's second row: Share with the leaderboard for a shop, Share with the Wallet for practice", async () => {
    actions.startGameAction.mockResolvedValue({ ok: true, data: started });
    actions.submitGameScoreAction.mockResolvedValue({ ok: true, data: { status: "unverified" } });
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await pickCafe();
    await playAndEnd();
    expect(screen.getByTestId("game-board-link").getAttribute("href")).toBe(
      `/game/leaderboard?shop=${CAFE}`,
    );
    expect(screen.queryByTestId("game-back")).toBeNull();
    cleanup();
    render(<GamePage userId={USER} start={startData()} testHook={false} />);
    await playAndEnd();
    expect(screen.getByTestId("game-back").getAttribute("href")).toBe("/wallet");
    expect(screen.queryByTestId("game-board-link")).toBeNull();
  });
});
