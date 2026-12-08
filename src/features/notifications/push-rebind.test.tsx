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

  it("[P3-14] a failed rebind is swallowed (no unhandled rejection)", async () => {
    rebindPush.mockRejectedValue(new Error("offline"));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      render(<PushRebind />);
      await waitFor(() => {
        expect(rebindPush).toHaveBeenCalledTimes(1);
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
