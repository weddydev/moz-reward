// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ownDocumentClick } from "./own-document";
import { TransitionLink } from "./TransitionLink";

const leaveSheets = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("@/components/ui/sheet-history", () => ({ leaveSheets }));

const at = (path: string): void => {
  window.history.replaceState(null, "", path);
};

beforeEach(() => {
  // Never settles: the tests through the link stop short of a real page load, which jsdom can't do.
  leaveSheets.mockReset().mockReturnValue(new Promise<void>(() => undefined));
});

/** P5-14 S-01 walk, fault B: the Settings map was blank from the menu, as the first page's CSP stayed in force. */
describe("[P5-14] a link to a page with a map loads it as its own document", () => {
  it("[P5-14] loads the page itself, after the open sheet's history entry is gone", async () => {
    at("/dashboard/requests");
    let left = (): void => undefined;
    leaveSheets.mockReturnValue(
      new Promise<void>((resolve) => {
        left = resolve;
      }),
    );
    const load = vi.fn<(href: string) => void>();
    render(
      // eslint-disable-next-line @next/next/no-html-link-for-pages -- the bare anchor is what is tested
      <a href="/dashboard/settings" onClick={(e) => void ownDocumentClick(e, load)}>
        Settings
      </a>,
    );
    expect(fireEvent.click(screen.getByText("Settings")), "the router is kept out").toBe(false);
    expect(load).not.toHaveBeenCalled();
    left();
    await vi.waitFor(() => {
      expect(load).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/dashboard/settings`);
    });
  });

  it.each([
    ["/dashboard/requests", "/dashboard/settings", 1],
    ["/dashboard", "/dashboard/settings?x=1", 1],
    ["/", "/join", 1],
    // Already on it: a reload would lose what is typed.
    ["/dashboard/settings", "/dashboard/settings", 0],
    ["/dashboard/settings", "/dashboard/requests", 0],
    ["/dashboard", "/dashboard/settings-old", 0],
  ])("[P5-14] TransitionLink from %s to %s: own document %i", (from, to, times) => {
    at(from);
    render(<TransitionLink href={to}>Go</TransitionLink>);
    fireEvent.click(screen.getByText("Go"));
    expect(leaveSheets).toHaveBeenCalledTimes(times);
  });

  it("[P5-14] a modified click stays the browser's (new tab)", () => {
    at("/dashboard");
    render(<TransitionLink href="/dashboard/settings">Go</TransitionLink>);
    fireEvent.click(screen.getByText("Go"), { metaKey: true });
    expect(leaveSheets).not.toHaveBeenCalled();
  });
});
