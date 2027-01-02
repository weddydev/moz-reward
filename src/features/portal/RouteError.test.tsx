// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/Button";
import type * as PressModule from "@/lib/motion/press";
import { RouteError } from "./RouteError";

const press = vi.hoisted(() => ({ celebrate: vi.fn(), ripple: vi.fn() }));
vi.mock("@/lib/motion/press", async (orig) => ({
  ...(await orig<typeof PressModule>()),
  celebrate: press.celebrate,
  ripple: press.ripple,
}));
const chunk = vi.hoisted(() => ({ fails: false }));
vi.mock("@/components/motion/molten-press", async (orig) => {
  const real = await orig<{ moltenPress: (el: HTMLElement) => () => void }>();
  return {
    get moltenPress() {
      if (chunk.fails) throw Object.assign(new Error("gone"), { name: "ChunkLoadError" });
      return real.moltenPress;
    },
  };
});

const error = { digest: "abc123" };
const button = (): HTMLElement => screen.getByRole("button", { name: "Try again" });
const loaded = async (): Promise<void> => {
  await act(async () => {
    await import("@/components/motion/molten-press");
    await Promise.resolve();
  });
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  chunk.fails = false;
});

describe("[P5-14] the error page's button: Button's look and motion, its effects loaded after the page", () => {
  it("is drawn exactly as Button draws it", () => {
    render(<RouteError error={error} retry={() => undefined} />);
    const mine = button().outerHTML;
    cleanup();
    render(
      <Button className="mt-2" onClick={() => undefined}>
        Try again
      </Button>,
    );
    expect(mine).toBe(button().outerHTML);
  });

  it("presses and tries again at once; the ripple and the one burst of sparks come with their code", async () => {
    const retry = vi.fn();
    render(<RouteError error={error} retry={retry} />);
    fireEvent.pointerDown(button(), { button: 0 });
    expect(button().classList.contains("down")).toBe(true);
    fireEvent.pointerUp(button());
    expect(button().classList.contains("down")).toBe(false);
    await loaded();
    fireEvent.pointerDown(button(), { button: 0 });
    fireEvent.keyDown(button(), { key: "Enter" });
    expect(press.ripple).toHaveBeenCalledTimes(2);
    fireEvent.click(button());
    fireEvent.click(button());
    expect(retry).toHaveBeenCalledTimes(2);
    expect(press.celebrate).toHaveBeenCalledTimes(1);
  });

  it("loads the page afresh when a piece of it couldn't be fetched: React keeps a failed lazy import for good", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { href: window.location.href, reload });
    vi.stubGlobal("reportError", vi.fn());
    const retry = vi.fn();
    const gone = Object.assign(new Error("Loading chunk 7 failed."), { name: "ChunkLoadError" });
    render(<RouteError error={gone} retry={retry} />);
    fireEvent.click(button());
    expect([reload.mock.calls.length, retry.mock.calls.length]).toEqual([1, 0]);
  });

  it("still tries again when the effects can't be fetched, and reports nothing", async () => {
    chunk.fails = true;
    const report = vi.fn();
    vi.stubGlobal("reportError", report);
    const retry = vi.fn();
    render(<RouteError error={error} retry={retry} />);
    await loaded();
    fireEvent.click(button());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(press.celebrate).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });
});
