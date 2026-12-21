// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lazyModule, loadWithOneRetry, useLazyModule } from "./lazy-module";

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

describe("[P5-09] loadWithOneRetry: a load after the page is reported, then tried once more (P5-C close)", () => {
  let reported: unknown[] = [];
  let visibility: DocumentVisibilityState = "visible";
  let online = true;
  beforeEach(() => {
    reported = [];
    visibility = "visible";
    online = true;
    vi.stubGlobal("reportError", (e: unknown) => reported.push(e));
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  const becomeVisible = (): void => {
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("hands the module over when it loads, and reports nothing", async () => {
    const use = vi.fn();
    loadWithOneRetry(() => Promise.resolve({ word: "prefs" }), use, "prefs");
    await flush();
    expect(use).toHaveBeenCalledExactlyOnceWith({ word: "prefs" });
    expect(reported).toEqual([]);
  });

  it("reports a failed load with its cause, then tries again on the next online event", async () => {
    const cause = chunkError();
    const load = vi
      .fn<() => Promise<{ word: string }>>()
      .mockRejectedValueOnce(cause)
      .mockResolvedValueOnce({ word: "prefs" });
    const use = vi.fn();
    loadWithOneRetry(load, use, "after-hydration");
    await flush();
    expect(use).not.toHaveBeenCalled();
    expect(reported).toHaveLength(1);
    expect(String(reported[0])).toMatch(/after-hydration failed to load/);
    expect((reported[0] as Error).cause).toBe(cause);
    window.dispatchEvent(new Event("online"));
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(use).toHaveBeenCalledExactlyOnceWith({ word: "prefs" });
  });

  it("tries again when the tab becomes visible while online, not while hidden or offline", async () => {
    const load = vi
      .fn<() => Promise<{ word: string }>>()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValueOnce({ word: "prefs" });
    const use = vi.fn();
    loadWithOneRetry(load, use, "prefs");
    await flush();
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    online = false;
    becomeVisible();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    online = true;
    becomeVisible();
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(use).toHaveBeenCalledOnce();
  });

  it("a second failure is reported and left: no third try, whatever events follow", async () => {
    const load = vi.fn<() => Promise<{ word: string }>>().mockRejectedValue(chunkError());
    const use = vi.fn();
    loadWithOneRetry(load, use, "prefs");
    await flush();
    window.dispatchEvent(new Event("online"));
    await flush();
    window.dispatchEvent(new Event("online"));
    becomeVisible();
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(reported).toHaveLength(2);
    expect(String(reported[1])).toMatch(/attempt 2/);
    expect(use).not.toHaveBeenCalled();
  });

  it("the cancel stops the wait and drops a load that lands late", async () => {
    let resolve: (m: { word: string }) => void = () => undefined;
    const late = vi.fn(
      () =>
        new Promise<{ word: string }>((r) => {
          resolve = r;
        }),
    );
    const use = vi.fn();
    const cancel = loadWithOneRetry(late, use, "prefs");
    cancel();
    resolve({ word: "prefs" });
    await flush();
    expect(use).not.toHaveBeenCalled();

    const failing = vi.fn<() => Promise<{ word: string }>>().mockRejectedValue(chunkError());
    const cancel2 = loadWithOneRetry(failing, use, "prefs");
    await flush();
    cancel2();
    window.dispatchEvent(new Event("online"));
    await flush();
    expect(failing).toHaveBeenCalledTimes(1);
  });
});
