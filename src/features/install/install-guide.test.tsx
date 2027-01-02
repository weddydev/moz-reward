// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetToasts, Toaster } from "@/components/ui/Toast";
import { InstallButton } from "@/features/landing/InstallButton";
import type * as LazyModule from "@/lib/lazy-module";
import { InstallChip } from "./InstallChip";
import { ShellInstallGuide } from "./ShellInstallGuide";
import { __resetInstall, installState } from "./store";

/** The guide's code: `fail` makes its fetch fail (offline, or a deploy replaced the file); `forget` is a new page. */
const chunk = vi.hoisted(() => ({ fail: true, asked: 0, forget: (): void => undefined }));
const burst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/lazy-module", async (original) => {
  const real = await original<typeof LazyModule>();
  return {
    ...real,
    lazyModule: () => {
      const load = () => {
        chunk.asked++;
        return chunk.fail
          ? Promise.reject(new TypeError("Failed to fetch dynamically imported module: x.js"))
          : Promise.resolve({
              InstallGuideSheet: ({ open }: { open: boolean }) =>
                open ? <p data-testid="guide" /> : null,
            });
      };
      let current = real.lazyModule(load);
      chunk.forget = () => {
        current = real.lazyModule(load);
      };
      return () => current();
    },
  };
});
vi.mock("@/lib/motion/press", async (original) => ({
  ...(await original<object>()),
  celebrate: burst,
}));

const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const WORDS = "We couldn't reach Moz Rewards. Please try again.";

async function tap(testId: string): Promise<void> {
  await act(async () => {
    screen.getByTestId(testId).click();
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  chunk.fail = true;
  chunk.asked = 0;
  chunk.forget();
  burst.mockClear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(SAFARI);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});
afterEach(() => {
  act(() => {
    __resetToasts();
  });
  cleanup();
  __resetInstall();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("[P5-14] the iPhone guide's code can't be fetched", () => {
  it("[P5-14] in the app: the tap says so, closes what it opened, and the next tap tries again", async () => {
    render(
      <>
        <InstallChip place="header" />
        <ShellInstallGuide />
        <Toaster />
      </>,
    );
    await tap("install-chip");
    expect(screen.getAllByText(WORDS).length).toBeGreaterThan(0);
    expect(installState().guideOpen).toBe(false);

    chunk.fail = false;
    await tap("install-chip");
    expect(screen.getByTestId("guide")).toBeInTheDocument();
  });

  it("[P5-14] on the shop page, which has no toasts: the card says so and nothing celebrates", async () => {
    render(<InstallButton />);
    await tap("landing-install-button");
    expect(screen.getByRole("alert")).toHaveTextContent(WORDS);
    expect(installState().guideOpen).toBe(false);
    expect(burst).not.toHaveBeenCalled();

    chunk.fail = false;
    await tap("landing-install-button");
    expect(screen.getByTestId("guide")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(burst).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] the early fetch on page load fails quietly: nobody has tapped yet", async () => {
    render(<InstallButton />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(chunk.asked).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
