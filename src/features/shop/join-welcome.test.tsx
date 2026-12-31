// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JoinWelcome } from "./JoinWelcome";

const where = (): string => `${window.location.pathname}${window.location.search}`;
const tick = (): void => {
  act(() => {
    vi.advanceTimersByTime(1);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("[P5-14] W6: the welcome shows once after joining", () => {
  it("shows, and takes `welcome` alone out of the address, so a refresh doesn't bring it back", () => {
    window.history.replaceState(null, "", "/shops/abc?welcome=1&rate=1");
    render(<JoinWelcome show shopName="Brew & Bloom" />);
    tick();
    expect(where()).toBe("/shops/abc?rate=1");
    expect(screen.getByTestId("join-welcome")).toHaveTextContent("Welcome to Brew & Bloom");
  });

  it("stays while the page is open, also when the page's data is fetched again without it", () => {
    window.history.replaceState(null, "", "/shops/abc?welcome=1");
    const { rerender } = render(<JoinWelcome show shopName="Brew & Bloom" />);
    tick();
    rerender(<JoinWelcome show={false} shopName="Brew & Bloom" />);
    expect(screen.getByTestId("join-welcome")).toBeInTheDocument();
  });

  it("shows when the open page turns into the welcome: a join from the shop page itself", () => {
    window.history.replaceState(null, "", "/shops/abc");
    // The join's own answer draws the member's page first, then the sheet opens `?welcome=1`.
    const { rerender } = render(<JoinWelcome show={false} shopName="Brew & Bloom" />);
    tick();
    window.history.replaceState(null, "", "/shops/abc?welcome=1");
    rerender(<JoinWelcome show shopName="Brew & Bloom" />);
    tick();
    expect(screen.getByTestId("join-welcome")).toBeInTheDocument();
    expect(where()).toBe("/shops/abc");
    rerender(<JoinWelcome show={false} shopName="Brew & Bloom" />);
    expect(screen.getByTestId("join-welcome")).toBeInTheDocument();
  });

  it("doesn't come back with a page the router kept (Back): its address no longer says welcome", () => {
    window.history.replaceState(null, "", "/shops/abc");
    render(<JoinWelcome show shopName="Brew & Bloom" />);
    tick();
    expect(screen.queryByTestId("join-welcome")).toBeNull();
  });

  it("is in the server's page, and nothing shows on an ordinary visit", () => {
    expect(renderToString(<JoinWelcome show shopName="Brew & Bloom" />)).toContain("Welcome to");
    window.history.replaceState(null, "", "/shops/abc?rate=1");
    const { container } = render(<JoinWelcome show={false} shopName="Brew & Bloom" />);
    tick();
    expect(container).toBeEmptyDOMElement();
    expect(where()).toBe("/shops/abc?rate=1");
  });
});
