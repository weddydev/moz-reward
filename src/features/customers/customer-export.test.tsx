// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  customerExportStateAction: vi.fn(),
  customerExportTokenAction: vi.fn(),
  requestCustomerExportAction: vi.fn(),
  stepUpForExportAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { CustomerExport, EXPORT_FOOTER_HOLD_MS, EXPORT_POLL_MS } = await import("./CustomerExport");
const { EXPORT_LIMIT_MESSAGE } = await import("@/lib/customer-export");

beforeEach(() => {
  vi.useFakeTimers();
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  actions.stepUpForExportAction.mockResolvedValue({ ok: true, data: { confirmed: true } });
  actions.requestCustomerExportAction.mockResolvedValue({
    ok: true,
    data: { exportId: "e1", status: "queued" },
  });
  actions.customerExportStateAction.mockResolvedValue({
    ok: true,
    data: { status: "preparing", downloadable: false, rowCount: null },
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[P2-16] CustomerExport: the footer after a step change", () => {
  it("[P2-16] a slow double tap on Confirm doesn't close the dialog through the Close that takes its place", async () => {
    render(<CustomerExport shopId="s1" members={3} allowance={{ left: 5, preparing: false }} />);
    fireEvent.click(screen.getByTestId("customers-export"));
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("export-confirm"));
      await Promise.resolve();
      await Promise.resolve();
    });
    const close = screen.getByTestId("export-close");
    // The second tap of a slow double tap lands on Close, 300 ms later.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const dialog = document.querySelector("dialog");
    fireEvent.click(close);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(dialog).toHaveAttribute("open");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_FOOTER_HOLD_MS);
    });
    fireEvent.click(screen.getByTestId("export-close"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(dialog).not.toHaveAttribute("open");
  });
});

describe("[P2-16] CustomerExport: a file that couldn't be prepared (fix-qa-1212 Owner 1)", () => {
  it("the failed step says so, that it counted towards today's exports, and Try again starts a new export from the code", async () => {
    actions.customerExportStateAction.mockResolvedValue({
      ok: true,
      data: { status: "failed", downloadable: false, rowCount: null },
    });
    render(<CustomerExport shopId="s1" members={3} allowance={{ left: 5, preparing: false }} />);
    fireEvent.click(screen.getByTestId("customers-export"));
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("export-confirm"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS + 10);
    });
    expect(screen.getByTestId("export-dialog")).toHaveAttribute("data-step", "failed");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Couldn’t prepare the file.");
    expect(alert.textContent).toContain("still counts towards today’s 5 exports");
    fireEvent.click(screen.getByTestId("export-retry"));
    expect(screen.getByTestId("export-dialog")).toHaveAttribute("data-step", "code");
    expect(screen.getByLabelText<HTMLInputElement>("Authenticator code").value).toBe("");
    // A new export: the code is asked for again (step-up), then a new request.
    expect(actions.requestCustomerExportAction).toHaveBeenCalledTimes(1);
  });
});

describe("[P4-10] CustomerExport: the daily limit is shown before the code (FOLLOWUPS L129)", () => {
  it("[P4-10] with none left today the dialog says so and asks for no code; nothing is sent", () => {
    render(<CustomerExport shopId="s1" members={3} allowance={{ left: 0, preparing: false }} />);
    fireEvent.click(screen.getByTestId("customers-export"));
    const dialog = screen.getByTestId("export-dialog");
    expect(dialog).toHaveAttribute("data-step", "limit");
    expect(screen.getByTestId("export-status").textContent).toBe(EXPORT_LIMIT_MESSAGE);
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(screen.queryByTestId("export-confirm")).toBeNull();
    expect(screen.getByTestId("export-close")).toBeInTheDocument();
    expect(actions.stepUpForExportAction).not.toHaveBeenCalled();
  });

  it("[P4-10] one still being prepared at the limit: the code step, without a count (the request picks it up again)", () => {
    render(<CustomerExport shopId="s1" members={3} allowance={{ left: 0, preparing: true }} />);
    fireEvent.click(screen.getByTestId("customers-export"));
    expect(screen.getByTestId("export-dialog")).toHaveAttribute("data-step", "code");
    expect(screen.queryByTestId("export-left")).toBeNull();
  });

  it("[P4-10] the code step says how many exports are left today, and a queued export refreshes the page's count", async () => {
    refresh.mockClear();
    const { rerender } = render(
      <CustomerExport shopId="s1" members={3} allowance={{ left: 2, preparing: false }} />,
    );
    fireEvent.click(screen.getByTestId("customers-export"));
    expect(screen.getByTestId("export-dialog")).toHaveAttribute("data-step", "code");
    expect(screen.getByTestId("export-left").textContent).toBe("2 of 5 exports left today.");
    rerender(<CustomerExport shopId="s1" members={3} allowance={{ left: 1, preparing: false }} />);
    expect(screen.getByTestId("export-left").textContent).toBe("1 of 5 exports left today.");
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("export-confirm"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("export-dialog")).toHaveAttribute("data-step", "preparing");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("[P4-10] a stale page (the limit was reached in another tab) shows the server's refusal on the code step", async () => {
    actions.stepUpForExportAction.mockResolvedValueOnce({
      ok: false,
      error: { code: "RATE_LIMITED", message: EXPORT_LIMIT_MESSAGE },
    });
    render(<CustomerExport shopId="s1" members={3} allowance={{ left: 1, preparing: false }} />);
    fireEvent.click(screen.getByTestId("customers-export"));
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("export-confirm"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("export-dialog")).toHaveAttribute("data-step", "limit");
    expect(screen.getByTestId("export-status").textContent).toBe(EXPORT_LIMIT_MESSAGE);
    expect(actions.requestCustomerExportAction).not.toHaveBeenCalled();
  });
});
