// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ setBoardOptInAction: vi.fn() }));
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("./actions", () => actions);
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/game/leaderboard",
}));
vi.mock("@/lib/use-hydrated", () => ({ useHydrated: () => true }));
vi.mock("@/lib/motion/fx", () => ({ burst: () => 0 }));
vi.mock("@/components/motion/TransitionLink", () => ({
  TransitionLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { GameBoardView } = await import("./GameBoardView");

const CAFE = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const BAKERY = "1c6f7d2f-6a4e-4c39-9a51-6f1f2b0e7c11";
const shops = [
  { shopId: CAFE, name: "Café Rio", logoUrl: null },
  { shopId: BAKERY, name: "Bun Bakery", logoUrl: null },
];
const rows = [
  { rank: 1, display: "Sam T.", score: 40, mine: false },
  { rank: 2, display: "Stacker 4821", score: 33, mine: true },
  { rank: 2, display: "Stacker 1200", score: 33, mine: false },
];

beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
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
  actions.setBoardOptInAction.mockReset();
  router.refresh.mockReset();
  router.replace.mockReset();
});
afterEach(() => {
  cleanup();
});

const view = (optedIn: boolean, list = rows) =>
  render(
    <GameBoardView shops={shops} shopId={CAFE} week="2026-12-07" optedIn={optedIn} rows={list} />,
  );

describe("[P4-07] Stack the Gold leaderboard", () => {
  it("[P4-07] rows with shared ranks, the player's own row marked, the week and no prizes", () => {
    view(true);
    const items = screen.getAllByTestId("board-row");
    expect(items.map((r) => r.textContent)).toEqual([
      "#1Sam T.40",
      "#2Stacker 4821You33",
      "#2Stacker 120033",
    ]);
    expect(items[1]?.hasAttribute("data-mine")).toBe(true);
    expect(screen.getByTestId("game-board-week").textContent).toContain(
      "Café Rio · week of 7 Dec 2026",
    );
    expect(screen.getByTestId("game-board-week").textContent).toContain("no prizes");
    expect(
      screen.getByRole("switch", { name: "Show me on leaderboards" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByTestId("game-board-hidden")).toBeNull();
  });

  it("[P4-07] opt in: off by default says no rank; switching on saves, then reloads the board", async () => {
    actions.setBoardOptInAction.mockResolvedValue({
      ok: true,
      data: { optedIn: true, handle: 4821 },
    });
    view(false, []);
    expect(screen.getByText("No scores this week yet")).toBeTruthy();
    expect(screen.getByTestId("game-board-hidden").textContent).toContain("no rank");
    const sw = screen.getByRole("switch", { name: "Show me on leaderboards" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(actions.setBoardOptInAction).toHaveBeenCalledWith({ optIn: true });
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("game-board-said").textContent).toBe("You're on the leaderboard.");
  });

  it("[P4-07] opt out: switching off saves; a refused save puts the switch back and says why", async () => {
    actions.setBoardOptInAction.mockResolvedValueOnce({
      ok: true,
      data: { optedIn: false, handle: 4821 },
    });
    view(true);
    const sw = screen.getByRole("switch", { name: "Show me on leaderboards" });
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(actions.setBoardOptInAction).toHaveBeenCalledWith({ optIn: false });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    actions.setBoardOptInAction.mockResolvedValueOnce({
      ok: false,
      error: { code: "RATE_LIMITED", message: "Too many attempts. Please try again in 5 minutes." },
    });
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("game-board-said").textContent).toContain("Too many attempts");
  });

  it("[P4-07] another joined shop's board through the picker", async () => {
    view(true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Bun Bakery/ }));
    });
    expect(router.replace).toHaveBeenCalledWith(`/game/leaderboard?shop=${BAKERY}`, {
      scroll: false,
    });
  });
});

describe("[P5-05] the leaderboard links the Game Rules (C-310)", () => {
  it("[P5-05] a 'Game Rules' link to the Game Rules page, with or without scores", () => {
    view(true);
    expect(screen.getByRole("link", { name: "Game Rules" }).getAttribute("href")).toBe(
      "/legal/game-rules",
    );
    cleanup();
    view(false, []);
    expect(screen.getByTestId("game-rules-link").getAttribute("href")).toBe("/legal/game-rules");
  });
});
