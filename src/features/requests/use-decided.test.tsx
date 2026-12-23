// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDecided } from "./use-decided";

const row = (id: string, status = "pending") => ({ id, status });
const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

describe("[P2-02] useDecided: a decided request leaves the list before the page refreshes", () => {
  it("hides it at once, keeps the others, and still hides it while the page is out of date", () => {
    const { result, rerender } = renderHook(({ rows }) => useDecided(rows), {
      initialProps: { rows: [row("a"), row("b"), row("c")] },
    });
    expect(ids(result.current.open)).toEqual(["a", "b", "c"]);
    act(() => {
      result.current.decided(row("a"));
    });
    expect(ids(result.current.open)).toEqual(["b", "c"]);
    rerender({ rows: [row("a"), row("b"), row("c"), row("d")] });
    expect(ids(result.current.open)).toEqual(["b", "c", "d"]);
    rerender({ rows: [row("b"), row("c"), row("d")] });
    expect(ids(result.current.open)).toEqual(["b", "c", "d"]);
  });

  it("shows it again in its new state: sent to the owner, or on the Approved tab", () => {
    const { result, rerender } = renderHook(({ rows }) => useDecided(rows), {
      initialProps: { rows: [row("a")] },
    });
    act(() => {
      result.current.decided(row("a"));
    });
    expect(result.current.open).toEqual([]);
    rerender({ rows: [row("a", "awaiting_owner")] });
    expect(ids(result.current.open)).toEqual(["a"]);
    rerender({ rows: [row("a", "approved")] });
    expect(ids(result.current.open)).toEqual(["a"]);
  });
});
