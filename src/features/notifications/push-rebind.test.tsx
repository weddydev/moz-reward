// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PushRebind } from "./PushRebind";

const rebindPush = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("./push-client", () => ({ rebindPush }));

afterEach(() => {
  cleanup();
  rebindPush.mockReset();
});

describe("PushRebind", () => {
  it("[P3-14] rebinds once after mount, with the push code fetched lazily; renders nothing", async () => {
    rebindPush.mockResolvedValue(undefined);
    const { container } = render(<PushRebind />);
    expect(container.innerHTML).toBe("");
    await waitFor(() => {
      expect(rebindPush).toHaveBeenCalledTimes(1);
    });
  });

  it("[P4-10] a chunk-load failure is dropped (no unhandled rejection, nothing reported)", async () => {
    rebindPush.mockRejectedValue(
      new TypeError("Failed to fetch dynamically imported module: /x.js"),
    );
    const unhandled = vi.fn();
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    process.on("unhandledRejection", unhandled);
    try {
      render(<PushRebind />);
      await waitFor(() => {
        expect(rebindPush).toHaveBeenCalledTimes(1);
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();
      expect(reportError).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      vi.unstubAllGlobals();
    }
  });

  it("[P4-10] any other failure is reported (to Sentry through reportError), not swallowed", async () => {
    const bug = new Error("subscription lookup broke");
    rebindPush.mockRejectedValue(bug);
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    try {
      render(<PushRebind />);
      await waitFor(() => {
        expect(reportError).toHaveBeenCalledWith(bug);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
