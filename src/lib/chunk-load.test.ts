import { afterEach, describe, expect, it, vi } from "vitest";
import { isChunkLoadError, reportUnlessChunkLoad } from "./chunk-load";

const named = (name: string, message: string): Error => Object.assign(new Error(message), { name });

describe("[P4-10] lazy chunk failures: dropped; anything else reported", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["webpack", named("ChunkLoadError", "Loading chunk 123 failed.")],
    ["webpack css", new Error("Loading CSS chunk app-pages failed")],
    ["Turbopack", new Error("Failed to load chunk /_next/static/chunks/abc.js")],
    [
      "Chromium",
      new TypeError("Failed to fetch dynamically imported module: https://x/_next/a.js"),
    ],
    ["Firefox", new TypeError("error loading dynamically imported module: https://x/a.js")],
    ["WebKit module", new TypeError("Importing a module script failed.")],
    ["WebKit fetch", new TypeError("Load failed")],
  ])("%s's chunk-load error is recognised", (_who, err) => {
    expect(isChunkLoadError(err)).toBe(true);
  });

  it.each([
    [
      "a module's own error",
      new TypeError("Cannot read properties of undefined (reading 'subscribe')"),
    ],
    ["a message merely containing the words", new Error("Upload failed: Load failed")],
    ["not an Error", "Load failed"],
    ["nothing", undefined],
  ])("%s is not a chunk-load error", (_what, err) => {
    expect(isChunkLoadError(err)).toBe(false);
  });

  it("drops a chunk-load failure and reports any other error through reportError", () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    reportUnlessChunkLoad(named("ChunkLoadError", "Loading chunk 9 failed."));
    expect(reportError).not.toHaveBeenCalled();
    const bug = new TypeError("rebindPush is not a function");
    reportUnlessChunkLoad(bug);
    expect(reportError).toHaveBeenCalledWith(bug);
    reportUnlessChunkLoad("plain string");
    expect(reportError).toHaveBeenLastCalledWith(new Error("plain string"));
  });

  it("without reportError the error is thrown on a fresh task (the global handler still sees it)", () => {
    vi.useFakeTimers();
    vi.stubGlobal("reportError", undefined);
    reportUnlessChunkLoad(new Error("boom"));
    expect(() => vi.runAllTimers()).toThrow("boom");
  });
});
