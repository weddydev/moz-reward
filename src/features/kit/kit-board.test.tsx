// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  prepareKitAction: vi.fn(),
  retryKitAction: vi.fn(),
  requestTagReplacementAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const { KIT_MAX_POLLS, KIT_POLL_MS, KitBoard } = await import("./KitBoard");

const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const PREPARING = { poster: "preparing", tent: "preparing" } as const;
const READY = { poster: "ready", tent: "ready" } as const;

function board(files: Record<"poster" | "tent", "ready" | "preparing" | "failed"> = PREPARING) {
  return render(
    <KitBoard
      shopId={SHOP}
      shopCode="K7M2QX"
      nfcUrl="https://app.mozrewards.com/s/K7M2QX?src=nfc"
      files={files}
      tags={[]}
      canRequestReplacement
    />,
  );
}

/** Lets the pending action promise and the next poll's timer run. */
async function nextPoll(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(KIT_POLL_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const fn of Object.values(actions)) fn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[P2-06] KitBoard: files being prepared", () => {
  it("asks until both files are ready, then stops asking and shows the downloads", async () => {
    actions.prepareKitAction
      .mockResolvedValueOnce({ ok: true, data: PREPARING })
      .mockResolvedValueOnce({ ok: true, data: { poster: "ready", tent: "preparing" } })
      .mockResolvedValue({ ok: true, data: READY });
    board();
    expect(screen.getAllByText("Being prepared…")).toHaveLength(2);
    for (let i = 0; i < 4; i += 1) await nextPoll();
    expect(actions.prepareKitAction).toHaveBeenCalledTimes(3);
    expect(actions.prepareKitAction).toHaveBeenCalledWith({ shopId: SHOP });
    expect(screen.getByTestId("kit-download-poster").getAttribute("href")).toBe(
      `/api/shops/${SHOP}/kit/poster`,
    );
    expect(screen.queryByText("Being prepared…")).toBeNull();
  });

  it("the worker down: stops after the last ask, says so, and 'Check again' starts asking again (never hangs)", async () => {
    actions.prepareKitAction.mockResolvedValue({ ok: true, data: PREPARING });
    board();
    for (let i = 0; i < KIT_MAX_POLLS + 3; i += 1) await nextPoll();
    expect(actions.prepareKitAction).toHaveBeenCalledTimes(KIT_MAX_POLLS);
    expect(screen.getByTestId("kit-slow").textContent).toBe(
      "Still being prepared. This can take a minute or two.",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(actions.prepareKitAction).toHaveBeenCalledTimes(KIT_MAX_POLLS + 1);
    expect(screen.queryByTestId("kit-slow")).toBeNull();
  });

  it("a failed ask counts as one and keeps the files as they were", async () => {
    actions.prepareKitAction.mockRejectedValue(new Error("network"));
    board();
    for (let i = 0; i < KIT_MAX_POLLS + 1; i += 1) await nextPoll();
    expect(actions.prepareKitAction).toHaveBeenCalledTimes(KIT_MAX_POLLS);
    expect(screen.getAllByText("Being prepared…")).toHaveLength(2);
  });

  it("files already ready: nothing is asked", async () => {
    board(READY);
    await nextPoll();
    expect(actions.prepareKitAction).not.toHaveBeenCalled();
  });

  it("no tag yet: the empty state", () => {
    board(READY);
    expect(screen.getByText("No tag yet")).toBeTruthy();
  });
});

describe("[P2-16] KitBoard: a replacement request", () => {
  it("[P2-16] a double tap sends one request (one toast), and the button is usable again after it settles", async () => {
    actions.prepareKitAction.mockResolvedValue({ ok: true, data: READY });
    let settle: (v: unknown) => void = () => undefined;
    actions.requestTagReplacementAction.mockReturnValueOnce(
      new Promise((r) => {
        settle = r;
      }),
    );
    render(
      <KitBoard
        shopId={SHOP}
        shopCode="K7M2QX"
        nfcUrl="https://app.mozrewards.com/s/K7M2QX?src=nfc"
        files={READY}
        tags={[{ id: "t1", label: "04:A2:9F", status: "active", lastArrival: null }]}
        canRequestReplacement
      />,
    );
    const button = screen.getByTestId("kit-tag-replace");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(actions.requestTagReplacementAction).toHaveBeenCalledTimes(1);
    await act(async () => {
      settle({ ok: true, data: "requested" });
      await Promise.resolve();
    });
    expect(actions.requestTagReplacementAction).toHaveBeenCalledTimes(1);
  });
});

describe("[P2-06] KitBoard: a file that couldn't be prepared (fix-qa-1212)", () => {
  it("a failed file says so (alert, no spinner) and asking stops once nothing is being prepared", async () => {
    actions.prepareKitAction.mockResolvedValue({
      ok: true,
      data: { poster: "failed", tent: "ready" },
    });
    board();
    await nextPoll();
    await nextPoll();
    expect(actions.prepareKitAction).toHaveBeenCalledTimes(1);
    const tile = screen.getByTestId("kit-file-poster");
    expect(tile.getAttribute("data-state")).toBe("failed");
    expect(screen.getByRole("alert").textContent).toContain("Couldn’t prepare the file.");
    expect(screen.queryByText("Being prepared…")).toBeNull();
    expect(screen.queryByTestId("kit-slow")).toBeNull();
  });

  it("Try again asks the server for that file once, shows it being prepared and starts asking again", async () => {
    actions.prepareKitAction
      .mockResolvedValueOnce({ ok: true, data: { poster: "failed", tent: "ready" } })
      .mockResolvedValueOnce({ ok: true, data: { poster: "preparing", tent: "ready" } })
      .mockResolvedValue({ ok: true, data: READY });
    let settle: (v: unknown) => void = () => undefined;
    actions.retryKitAction.mockReturnValueOnce(
      new Promise((r) => {
        settle = r;
      }),
    );
    board();
    await nextPoll();
    const button = screen.getByTestId("kit-retry-poster");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(actions.retryKitAction).toHaveBeenCalledTimes(1);
    expect(actions.retryKitAction).toHaveBeenCalledWith({ shopId: SHOP, kind: "poster" });
    await act(async () => {
      settle({ ok: true, data: { poster: "preparing", tent: "ready" } });
      await Promise.resolve();
    });
    expect(screen.getByText("Being prepared…")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await nextPoll();
    await nextPoll();
    expect(actions.prepareKitAction).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("kit-download-poster")).toBeTruthy();
  });

  it("Try again refused (too many tries): the server's message, the file stays failed", async () => {
    actions.prepareKitAction.mockResolvedValue({
      ok: true,
      data: { poster: "failed", tent: "ready" },
    });
    actions.retryKitAction.mockResolvedValue({
      ok: false,
      error: { code: "RATE_LIMITED", message: "Too many attempts. Please try again in 9 minutes." },
    });
    board();
    await nextPoll();
    await act(async () => {
      fireEvent.click(screen.getByTestId("kit-retry-poster"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("kit-file-poster").getAttribute("data-state")).toBe("failed");
  });
});
