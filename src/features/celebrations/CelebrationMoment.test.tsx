// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CELEBRATION_SAMPLES } from "@/features/dev/motion/CelebrationDemo";
import { CELEBRATION } from "@/lib/celebration";
import type * as Sound from "@/lib/sound";
import CelebrationMoment from "./CelebrationMoment";

const sound = vi.hoisted(() => ({ held: 0, holds: 0 }));
vi.mock("@/lib/sound", async (importOriginal) => {
  const real = await importOriginal<typeof Sound>();
  return {
    ...real,
    holdSoundBuild: () => {
      sound.holds += 1;
      sound.held += 1;
      const release = real.holdSoundBuild();
      return () => {
        sound.held -= 1;
        release();
      };
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/wallet",
}));

/**
 * P2-16 (C-130 follow-up): the dialog opens a frame after the mount (`openOnFrame`), and a frame-starved browser
 * (Linux WebKit, KI-10: ~1 frame a second after a load) can hold that frame back for a second or more. The
 * moment's timeline (the pour, then the unlock; the live region) starts from the open, so what the customer sees
 * starts at the beginning, never already unlocked (CI 47594632866, `celebrations.spec` "a tap skips…" on iphone14).
 */

// jsdom has no modal dialog, matchMedia or observers; only `open` matters here.
beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  class Quiet {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] {
      return [];
    }
  }
  vi.stubGlobal("ResizeObserver", Quiet);
  vi.stubGlobal("IntersectionObserver", Quiet);
});

let frames: FrameRequestCallback[];
beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames[id - 1] = () => {};
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const runFrames = (): void => {
  act(() => {
    for (const cb of frames.splice(0)) cb(performance.now());
  });
};

describe("[P2-16] celebration moment: the timeline starts when the dialog opens", () => {
  it("[P2-16] a held-back opening frame holds the pour and the live region; both start from the open", () => {
    render(<CelebrationMoment moment={CELEBRATION_SAMPLES.reward} onDone={() => {}} />);
    const moment = screen.getByTestId("celebration");
    expect(document.querySelector("dialog")?.open).toBe(false);
    // Far longer than the pour delay and the announcement, with no frame drawn: nothing has started.
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs + 2_000);
    });
    expect(moment.getAttribute("data-state")).toBe("rising");
    expect(screen.getByTestId("celebration-live").textContent).toBe("");
    runFrames();
    expect(document.querySelector("dialog")?.open).toBe(true);
    expect(moment.getAttribute("data-state")).toBe("rising");
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs);
    });
    expect(moment.getAttribute("data-state")).not.toBe("rising");
    expect(screen.getByTestId("celebration-live").textContent).not.toBe("");
  });
});

describe("[P3-14] celebration moment: the sound's first build waits for the whole moment", () => {
  it("[P3-14] holds the first AudioContext build from mount to unmount (celebrations @perf 97 ms, 10 Dec)", () => {
    sound.held = 0;
    sound.holds = 0;
    const view = render(
      <CelebrationMoment moment={CELEBRATION_SAMPLES.reward} onDone={() => {}} />,
    );
    expect(sound.holds).toBe(1); // at mount, before the dialog's first frame
    expect(sound.held).toBe(1);
    runFrames();
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs + 5_000); // gaps between its steps
    });
    expect(sound.held).toBe(1);
    view.unmount();
    expect(sound.held).toBe(0);
  });
});
