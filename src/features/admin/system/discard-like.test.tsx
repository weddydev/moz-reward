// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FailedJobView } from "./ops-view";

const actions = vi.hoisted(() => ({
  failedJobAction: vi.fn(),
  previewDiscardLikeAction: vi.fn(),
  stepUpForDiscardLikeAction: vi.fn(),
  discardLikeAction: vi.fn(),
  stepUpForJobRetryAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/admin/system",
}));

const { FailedJobsTable, discardLikeQuestion, retryQuestion } = await import("./FailedJobsTable");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("1024px"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
});
afterEach(() => {
  cleanup();
});

const row = (over: Partial<FailedJobView> = {}): FailedJobView => ({
  id: "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11",
  job: "pdf:kit",
  failedAt: "12 Dec 2026, 10:00",
  attempts: 5,
  retries: 0,
  status: "failed",
  statusLabel: "Failed",
  tone: "danger",
  error: "Error: render timeout",
  note: null,
  canRetry: true,
  canDiscard: true,
  canDiscardLike: true,
  ...over,
});

async function press(el: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(el);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("[P2-15] Discard all like this (fix-qa-1212 M7)", () => {
  it("only a failed file job offers it", () => {
    render(
      <FailedJobsTable rows={[row(), row({ id: "x2", canDiscardLike: false })]} olderHref={null} />,
    );
    expect(screen.getAllByTestId("failed-job-discard-like")).toHaveLength(1);
  });

  it("asks the server how many, then the code dialog names that number", async () => {
    actions.previewDiscardLikeAction.mockResolvedValue({
      ok: true,
      data: { job: "pdf:kit", count: 3, shownAt: "2026-12-12T14:00:00.000Z" },
    });
    render(<FailedJobsTable rows={[row()]} olderHref={null} />);
    await press(screen.getByTestId("failed-job-discard-like"));
    expect(actions.previewDiscardLikeAction).toHaveBeenCalledWith({
      failedJobId: "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11",
    });
    expect(screen.getByText(discardLikeQuestion("pdf:kit", 3))).toBeTruthy();
    expect(discardLikeQuestion("pdf:kit", 3)).toMatch(
      /^Discard 3 failed pdf:kit jobs with this error\?/,
    );
    expect(discardLikeQuestion("pdf:kit", 1)).toMatch(/^Discard 1 failed pdf:kit job with/);
    expect(actions.discardLikeAction).not.toHaveBeenCalled();
  });

  it("[P5-14] an older page says so and leads back to the newest, at the jobs and not the page's top", () => {
    const { rerender } = render(
      <FailedJobsTable rows={[row()]} olderHref="/admin/system?before=x#failed-jobs" />,
    );
    expect(screen.queryByText("Back to the newest")).toBeNull();
    expect(screen.getByTestId("failed-jobs")).toHaveAttribute("id", "failed-jobs");
    rerender(<FailedJobsTable rows={[]} olderHref={null} older />);
    expect(screen.getByText("Back to the newest")).toHaveAttribute(
      "href",
      "/admin/system#failed-jobs",
    );
  });

  it("nothing left to discard: no dialog", async () => {
    actions.previewDiscardLikeAction.mockResolvedValue({
      ok: true,
      data: { job: "pdf:kit", count: 0, shownAt: "2026-12-12T14:00:00.000Z" },
    });
    render(<FailedJobsTable rows={[row()]} olderHref={null} />);
    await press(screen.getByTestId("failed-job-discard-like"));
    expect(screen.queryByText(/with this error\?/)).toBeNull();
  });
});

describe("[P5-14] Retry with a step-up", () => {
  const link = row({ job: "email:shop-activated", canDiscardLike: false });
  const needsCode = {
    ok: false,
    error: { code: "MFA_REQUIRED", message: "Confirm it's you to continue." },
  };

  it("asks for the code, then retries that job once more", async () => {
    actions.failedJobAction
      .mockResolvedValueOnce(needsCode)
      .mockResolvedValueOnce({ ok: true, data: { status: "retrying" } });
    actions.stepUpForJobRetryAction.mockResolvedValue({ ok: true, data: { confirmed: true } });
    render(<FailedJobsTable rows={[link]} olderHref={null} />);
    await press(screen.getByTestId("failed-job-retry"));
    expect(screen.getByText(retryQuestion("email:shop-activated"))).toBeTruthy();
    fireEvent.change(screen.getByTestId("job-retry-step-up-code"), { target: { value: "123456" } });
    await press(screen.getByTestId("job-retry-step-up-confirm"));
    expect(actions.stepUpForJobRetryAction).toHaveBeenCalledWith({
      failedJobId: link.id,
      code: "123456",
    });
    expect(actions.failedJobAction).toHaveBeenCalledTimes(2);
    expect(actions.failedJobAction).toHaveBeenLastCalledWith({
      failedJobId: link.id,
      action: "retry",
    });
    expect(screen.queryByText(retryQuestion("email:shop-activated"))).toBeNull();
  });

  it("a retry that needs no code opens no dialog", async () => {
    actions.failedJobAction.mockResolvedValue({ ok: true, data: { status: "retrying" } });
    render(<FailedJobsTable rows={[row()]} olderHref={null} />);
    await press(screen.getByTestId("failed-job-retry"));
    expect(screen.queryByTestId("job-retry-step-up-code")).toBeNull();
    expect(actions.failedJobAction).toHaveBeenCalledTimes(1);
  });
});
