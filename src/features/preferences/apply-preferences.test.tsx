// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplyPreferences } from "./ApplyPreferences";

// The after-hydration chunk can't be fetched (a tab left open across a deploy that removed it).
vi.mock("./after-hydration", () => {
  throw new TypeError("Failed to fetch dynamically imported module: after-hydration.js");
});
vi.mock("@/lib/preferences", () => ({ applyMotionPreference: () => undefined }));
vi.mock("@/lib/sound", () => ({ armSound: () => undefined }));

let reported: unknown[] = [];
beforeEach(() => {
  reported = [];
  vi.stubGlobal("reportError", (e: unknown) => reported.push(e));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * P5-C close MEDIUM: the chunk carries the P5-09 accessibility watchers and the cross-tab / profile preference sync,
 * so a failed load is reported, never swallowed (ENGINEERING §17); the retry is `loadWithOneRetry`'s (lazy-module test).
 */
describe("[P5-09] ApplyPreferences: a failed after-hydration load is reported", () => {
  it("[P5-09] reports the failed load, naming the chunk", async () => {
    render(<ApplyPreferences account="none" />);
    await vi.waitFor(() => {
      expect(reported).toHaveLength(1);
    });
    expect(String(reported[0])).toMatch(/after-hydration failed to load/);
  });
});
