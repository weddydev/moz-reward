// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoverPhoto } from "./CoverPhoto";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("[PD-11] CoverPhoto: a cover that can't load gives way to the ground (FOLLOWUPS, PD-A QA)", () => {
  it("[PD-11] shows the photo, and removes it when it fails to load", () => {
    render(<CoverPhoto src="https://cdn.example/cover.webp" sizes="100vw" testId="cover" eager />);
    const img = screen.getByTestId("cover");
    expect(img.tagName).toBe("IMG");
    act(() => {
      fireEvent.error(img);
    });
    expect(screen.queryByTestId("cover")).toBeNull();
  });

  it("[PD-11] a photo that failed before hydration (complete, no pixels) is removed at mount", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
    render(
      <CoverPhoto src="https://cdn.example/missing.webp" sizes="100vw" testId="cover" eager />,
    );
    expect(screen.queryByTestId("cover")).toBeNull();
  });

  it("[PD-11] a loaded photo stays; a new src gets its own chance", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    const width = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1200);
    const { rerender } = render(
      <CoverPhoto src="https://cdn.example/a.webp" sizes="100vw" testId="cover" />,
    );
    expect(screen.getByTestId("cover")).toBeTruthy();
    act(() => {
      fireEvent.error(screen.getByTestId("cover"));
    });
    expect(screen.queryByTestId("cover")).toBeNull();
    width.mockReturnValue(0);
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    rerender(<CoverPhoto src="https://cdn.example/b.webp" sizes="100vw" testId="cover" />);
    expect(screen.getByTestId("cover").getAttribute("src")).toBe("https://cdn.example/b.webp");
  });
});

describe("[P5-14] CoverPhoto with a fallback: a logo that can't load shows the shop's coin", () => {
  it("[P5-14] swaps to the fallback when the logo fails, and not before", () => {
    render(
      <CoverPhoto
        src="https://cdn.example/logo.webp"
        size={48}
        testId="logo"
        eager
        fallback={<span data-testid="coin" />}
      />,
    );
    expect(screen.queryByTestId("coin")).toBeNull();
    act(() => {
      fireEvent.error(screen.getByTestId("logo"));
    });
    expect(screen.queryByTestId("logo")).toBeNull();
    expect(screen.getByTestId("coin")).toBeTruthy();
  });
});
