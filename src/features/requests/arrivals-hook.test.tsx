// @vitest-environment jsdom
import { render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sound", () => ({ play: () => undefined }));

const { useArrivals } = await import("./use-arrivals");
const { QueueOfflineNotice } = await import("./RequestsQueue");

const row = (id: string, minute: number) => ({
  id,
  requestedIso: `2026-12-05T10:${String(minute).padStart(2, "0")}:00Z`,
});

describe("[P2-16] useArrivals keeps a running arrival", () => {
  it("[P2-16] a second arrival doesn't cut the first one's glow; a new key clears both", () => {
    const a = row("a", 1);
    const b = row("b", 2);
    const c = row("c", 3);
    const { result, rerender } = renderHook(
      ({ rows, k }: { rows: ReturnType<typeof row>[]; k: string }) => useArrivals(rows, k, true),
      { initialProps: { rows: [a], k: "open" } },
    );
    expect([...result.current]).toEqual([]);
    rerender({ rows: [a, b], k: "open" });
    expect([...result.current]).toEqual(["b"]);
    rerender({ rows: [a, b, c], k: "open" });
    expect([...result.current].sort()).toEqual(["b", "c"]);
    // A row that left (approved elsewhere) leaves the set too.
    rerender({ rows: [a, c], k: "open" });
    expect([...result.current]).toEqual(["c"]);
    rerender({ rows: [a, c], k: "owner" });
    expect([...result.current]).toEqual([]);
  });
});

describe("[P2-16] QueueOfflineNotice", () => {
  it("[P2-16] keeps its live region mounted and swaps only the text, so going offline is announced", () => {
    const { rerender } = render(<QueueOfflineNotice offline={false} />);
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
    rerender(<QueueOfflineNotice offline />);
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent("You're offline.");
  });
});
