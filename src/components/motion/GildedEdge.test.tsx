// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GildedEdge } from "./GildedEdge";

/** FOLLOWUPS 64a: the edge is drawn by script, so on a slow phone it came with a pop well after the card. */
const animate = vi.fn((_keyframes: unknown, _options: unknown) => ({}) as Animation);

const card = (
  <div>
    <GildedEdge />
  </div>
);

beforeEach(() => {
  class Observer {
    observe = vi.fn();
    disconnect = vi.fn();
  }
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
  Object.assign(SVGElement.prototype, { animate, getTotalLength: () => 100 });
});

afterEach(() => {
  animate.mockClear();
  document.documentElement.classList.remove("rm");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(SVGElement.prototype, "animate");
  Reflect.deleteProperty(SVGElement.prototype, "getTotalLength");
});

describe("[P5-14] a card that loses its gilded edge", () => {
  it("isn't left paused when the edge went while the card was off screen", () => {
    let seen: IntersectionObserverCallback | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: IntersectionObserverCallback) {
          seen = cb;
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    const { container, rerender } = render(
      <div>
        <GildedEdge />
      </div>,
    );
    const host = container.firstElementChild;
    act(() => {
      seen?.(
        [{ isIntersecting: false } as IntersectionObserverEntry],
        {} as unknown as IntersectionObserver,
      );
    });
    expect(host).toHaveAttribute("data-paused");
    rerender(<div />);
    expect(container.firstElementChild).toBe(host);
    expect(host).not.toHaveAttribute("data-paused");
  });
});

describe("[P5-14] the gilded edge of a card that was already on screen", () => {
  it("fades in once when the script draws it, and leaves nothing running", async () => {
    const host = document.createElement("div");
    host.innerHTML = renderToString(card);
    document.body.append(host);
    expect(host.querySelector(".sm-gem"), "the server sends no edge").toBeNull();
    const root = await act(async () => hydrateRoot(host, card));
    expect(host.querySelector(".sm-gem")).not.toBeNull();
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.instances[0]).toBe(host.querySelector("svg"));
    expect(animate).toHaveBeenCalledWith(
      [{ opacity: 0 }, { opacity: 1 }],
      expect.objectContaining({ duration: 280, fill: "none" }),
    );
    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it("holds still under reduced motion: simply there, no fade", async () => {
    document.documentElement.classList.add("rm");
    const host = document.createElement("div");
    host.innerHTML = renderToString(card);
    document.body.append(host);
    const root = await act(async () => hydrateRoot(host, card));
    expect(host.querySelector(".sm-gem")).not.toBeNull();
    expect(animate).not.toHaveBeenCalled();
    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it("is simply there on a card the browser draws itself (the next page, a new row)", () => {
    const { container } = render(card);
    expect(container.querySelector(".sm-gem")).not.toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });
});
