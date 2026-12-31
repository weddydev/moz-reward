// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { replayGame } from "@/lib/game/replay";
import { STACK } from "@/lib/game/stack";
import StackGame, { stillState } from "./StackGame";
import type { GameResult } from "./types";

const sound = vi.hoisted(() => ({ held: 0, played: [] as string[] }));
vi.mock("@/lib/sound", () => ({
  holdSoundBuild: () => {
    sound.held += 1;
    let open = true;
    return () => {
      if (open) sound.held -= 1;
      open = false;
    };
  },
  play: (name: string) => {
    sound.played.push(name);
    return true;
  },
}));
vi.mock("@/lib/haptics", () => ({ haptic: () => false }));
vi.mock("@/lib/motion/fx", () => ({ burst: () => 0 }));

let frames: FrameRequestCallback[];
let clock = 0;
let resized: (() => void) | null = null;

beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resized = cb;
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  // The game's card carries the gilded edge, which sleeps off screen (P4-B close D1).
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
});

beforeEach(() => {
  frames = [];
  clock = 0;
  sound.held = 0;
  sound.played = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames[id - 1] = () => {};
  });
  // jsdom has no 2D canvas: the renderer draws nothing, the game runs the same.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  setHidden(false);
});

/** Runs the queued frames, `n` times, 1/60 s apart. */
function tick(n = 1): void {
  for (let i = 0; i < n; i += 1) {
    clock += 1000 / 60;
    act(() => {
      for (const cb of frames.splice(0)) cb(clock);
    });
  }
}
const pending = () => frames.filter((f) => f.length > 0 || f.toString() !== "() => {}").length;

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount(onOver: (r: GameResult) => void = () => {}) {
  const view = render(<StackGame seed={7} onOver={onOver} testHook />);
  const hook = window.__mozGame;
  if (!hook) throw new Error("no test hook");
  return { view, hook, surface: view.getByTestId("game-surface") };
}

describe("[P4-06] Stack the Gold engine", () => {
  it("[P4-06] the rAF loop stops while the tab is hidden and resumes from the same state", () => {
    const { hook } = mount();
    tick(10);
    expect(hook.running()).toBe(true);
    const before = hook.state();
    setHidden(true);
    expect(hook.running()).toBe(false);
    const framesWhileHidden = hook.frames();
    clock += 60_000; // a minute away
    tick(0);
    expect(hook.frames()).toBe(framesWhileHidden);
    setHidden(false);
    expect(hook.running()).toBe(true);
    tick(1); // the first frame after the pause moves nothing
    expect(hook.state().moving.x).toBe(before.moving.x);
    expect(hook.state().t).toBe(before.t);
    tick(1);
    expect(hook.state().t).toBeGreaterThan(before.t);
  });

  it("[P4-06] two taps within one frame are one drop", () => {
    const { hook, surface } = mount();
    tick(10);
    hook.aim("perfect");
    fireEvent.pointerDown(surface, { pointerType: "touch", button: 0 });
    fireEvent.pointerDown(surface, { pointerType: "touch", button: 0 });
    tick(1);
    expect(hook.state().drops).toBe(1);
    expect(hook.state().score).toBe(1);
  });

  it("[P4-06] Space and Enter drop; a held key repeats nothing; a right click doesn't drop", () => {
    const { hook, surface } = mount();
    tick(10);
    hook.aim("perfect");
    fireEvent.keyDown(window, { key: " " });
    tick(10);
    expect(hook.state().score).toBe(1);
    hook.aim("perfect");
    fireEvent.keyDown(window, { key: "Enter", repeat: true });
    tick(10);
    expect(hook.state().score).toBe(1);
    fireEvent.keyDown(window, { key: "Enter" });
    tick(10);
    expect(hook.state().score).toBe(2);
    hook.aim("perfect");
    fireEvent.pointerDown(surface, { pointerType: "mouse", button: 2 });
    tick(10);
    expect(hook.state().score).toBe(2);
  });

  it("[P4-06] a resize keeps the game state", () => {
    const { hook } = mount();
    tick(10);
    hook.aim("perfect");
    fireEvent.keyDown(window, { key: " " });
    tick(5);
    const before = hook.state();
    act(() => {
      resized?.();
    });
    expect(hook.state()).toBe(before);
  });

  it("[P4-06] game over: the loop ends after the bar has fallen, reports once and releases the sound hold", () => {
    const onOver = vi.fn();
    const { hook } = mount(onOver);
    expect(sound.held).toBe(1); // held for the whole game
    tick(10);
    hook.aim("miss");
    fireEvent.keyDown(window, { key: " " });
    tick(1);
    expect(hook.state().phase).toBe("over");
    expect(onOver).not.toHaveBeenCalled(); // the bar is still falling
    tick(120);
    expect(onOver).toHaveBeenCalledTimes(1);
    expect(onOver.mock.calls[0]?.[0]).toMatchObject({ score: 0, drops: 1, seed: 7 });
    expect(hook.running()).toBe(false);
    expect(sound.held).toBe(0);
    expect(pending()).toBe(0);
  });

  it("[P4-06] drops play the shared sounds (tick; credit on a perfect drop), nothing at game over", () => {
    const { hook } = mount();
    tick(10);
    hook.aim("perfect");
    fireEvent.keyDown(window, { key: " " });
    tick(10);
    expect(sound.played).toEqual(["credit"]);
    hook.aim("miss");
    fireEvent.keyDown(window, { key: " " });
    tick(10);
    expect(sound.played).toEqual(["credit"]);
  });

  it("[P4-06] the window moved to a screen with another DPR: the canvas re-sizes crisp, the game goes on", () => {
    const listeners: (() => void)[] = [];
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: true,
          media: query,
          addEventListener: (_: string, cb: () => void) => listeners.push(cb),
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 300,
      height: 400,
    } as DOMRect);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    const { hook, view } = mount();
    const canvas = view.getByTestId("game-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBe(300);
    tick(5);
    const before = hook.state();
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
    act(() => {
      listeners.at(-1)?.();
    });
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(800);
    expect(hook.state()).toBe(before);
    expect(listeners.length).toBeGreaterThan(1); // it now watches the new DPR
  });

  it("[P4-06] unmounting stops everything and removes the test hook", () => {
    const { view } = mount();
    tick(2);
    view.unmount();
    expect(window.__mozGame).toBeUndefined();
    expect(sound.held).toBe(0);
  });
  it("[P4-07] the game reports each drop's time since spawn, and an aimed game replays on the server", () => {
    const onOver = vi.fn<(r: GameResult) => void>();
    const { hook } = mount(onOver);
    tick(10);
    for (let i = 0; i < 3; i += 1) {
      hook.aim("perfect");
      fireEvent.keyDown(window, { key: " " });
      tick(3);
    }
    hook.aim("miss");
    fireEvent.keyDown(window, { key: " " });
    tick(120);
    expect(onOver).toHaveBeenCalledTimes(1);
    const result = onOver.mock.calls[0]![0];
    expect(result).toMatchObject({ score: 3, perfects: 3, drops: 4, seed: 7 });
    expect(result.dropTimes).toHaveLength(4);
    expect(replayGame(result.seed, result.dropTimes)).toEqual({
      score: 3,
      perfects: 3,
      overAt: 3,
      badAt: -1,
    });
  });
});

describe("[P4-06] the md-up screens' still stack (P4-B close D2)", () => {
  it("[P4-06] a still of `height` bars: each overlaps the one below by more than the game's minimum, the top in view", () => {
    for (const height of [1, 7, 22, 40]) {
      const s = stillState(height);
      expect(s.bars).toHaveLength(height);
      for (let i = 1; i < s.bars.length; i += 1) {
        const [a, b] = [s.bars[i - 1], s.bars[i]];
        if (!a || !b) throw new Error("bar missing");
        const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        expect(overlap).toBeGreaterThan(STACK.minOverlap);
        expect(b.w).toBeLessThanOrEqual(a.w);
      }
      expect(s.camera).toBe(Math.max(0, height - 1 - STACK.cameraLag));
    }
  });

  it("[P5-14] game over's still is the finished stack: its score's bars and none still sliding", () => {
    const s = stillState(3, true);
    expect(s).toMatchObject({ phase: "over", score: 2 });
    expect(s.bars).toHaveLength(3);
    expect(stillState(3).phase).toBe("playing");
  });
});
