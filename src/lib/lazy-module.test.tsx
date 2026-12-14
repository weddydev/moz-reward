// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lazyModule, useLazyModule } from "./lazy-module";

const chunkError = (): Error => new TypeError("Failed to fetch dynamically imported module: x.js");

function Probe({
  load,
  wanted,
  onChunkFail,
}: {
  load: () => Promise<{ word: string }>;
  wanted: boolean;
  onChunkFail?: () => void;
}): React.JSX.Element {
  const mod = useLazyModule(load, wanted, onChunkFail);
  return <p data-testid="probe">{mod ? mod.word : "none"}</p>;
}

describe("[P4-10] lazyModule: one fetch shared, a failure forgotten", () => {
  it("shares one import between a preload and the opening", async () => {
    const load = vi.fn(() => Promise.resolve({ word: "sheet" }));
    const get = lazyModule(load);
    const [a, b] = await Promise.all([get(), get()]);
    expect(a).toBe(b);
    await get();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("tries again after a failed fetch", async () => {
    const load = vi
      .fn<() => Promise<{ word: string }>>()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValueOnce({ word: "sheet" });
    const get = lazyModule(load);
    await expect(get()).rejects.toThrow(/dynamically imported/);
    await expect(get()).resolves.toEqual({ word: "sheet" });
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("[P4-10] useLazyModule: nothing fetched until wanted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches only once wanted, then keeps the module when no longer wanted", async () => {
    const load = vi.fn(() => Promise.resolve({ word: "sheet" }));
    function Host(): React.JSX.Element {
      const [wanted, setWanted] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setWanted((w) => !w);
            }}
          >
            toggle
          </button>
          <Probe load={load} wanted={wanted} />
        </>
      );
    }
    render(<Host />);
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByTestId("probe")).toHaveTextContent("none");
    await act(async () => {
      screen.getByRole("button").click();
      await Promise.resolve();
    });
    expect(await screen.findByText("sheet")).toBeInTheDocument();
    await act(async () => {
      screen.getByRole("button").click();
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe")).toHaveTextContent("sheet");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("calls onChunkFail when the chunk can't be fetched, and reports nothing", async () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const onChunkFail = vi.fn();
    render(<Probe load={() => Promise.reject(chunkError())} wanted onChunkFail={onChunkFail} />);
    await vi.waitFor(() => {
      expect(onChunkFail).toHaveBeenCalledTimes(1);
    });
    expect(reportError).not.toHaveBeenCalled();
    expect(screen.getByTestId("probe")).toHaveTextContent("none");
  });

  it("reports a failure that isn't a chunk fetch, without onChunkFail", async () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const onChunkFail = vi.fn();
    const bug = new TypeError("Cannot read properties of undefined (reading 'x')");
    render(<Probe load={() => Promise.reject(bug)} wanted onChunkFail={onChunkFail} />);
    await vi.waitFor(() => {
      expect(reportError).toHaveBeenCalledWith(bug);
    });
    expect(onChunkFail).not.toHaveBeenCalled();
  });
});
