// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { walletView } from "./view";
import { WalletPage } from "./WalletPage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/wallet",
}));
// The explainer fetches its code with an effect-time import(); left real, that import can resolve after the file's
// environment is torn down (CI coverage run: EnvironmentTeardownError, KI-356). It is not under test here.
vi.mock("@/features/notifications/LazyPushExplainer", () => ({ LazyPushExplainer: () => null }));

beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  class Quiet {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal("ResizeObserver", Quiet);
  vi.stubGlobal("IntersectionObserver", Quiet);
});

const view = walletView([], 0, new Date("2026-12-10T12:00:00Z"));
const greeting = { part: "Good afternoon", name: "Aisha" };

describe("[P4-06] Wallet daily game card (C-63)", () => {
  it("[P4-06] shows the card (mobile slot below the summary, desktop slot in the right column) linking to /game", () => {
    render(<WalletPage view={view} greeting={greeting} game />);
    const cards = screen.getAllByTestId("wallet-game-card");
    expect(cards).toHaveLength(2);
    // Mobile: hidden from lg up; desktop: inside the right column, which shows from lg up.
    expect(cards[0]?.className).toContain("lg:hidden");
    expect(cards[1]?.closest("aside")).not.toBeNull();
    for (const play of screen.getAllByTestId("wallet-game-play"))
      expect(play.getAttribute("href")).toBe("/game");
  });

  it("[P4-06] hides the card while the game is unavailable (paused)", () => {
    render(<WalletPage view={view} greeting={greeting} game={false} />);
    expect(screen.queryByTestId("wallet-game-card")).toBeNull();
  });
});
