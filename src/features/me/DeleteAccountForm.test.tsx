// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETED_PATH, DeleteStep } from "./DeleteAccountForm";

const mocks = vi.hoisted(() => ({ action: vi.fn(), signOut: vi.fn(), clear: vi.fn() }));
vi.mock("./actions", () => ({ deleteMyAccountAction: mocks.action }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: mocks.signOut } }));
vi.mock("@/features/auth/clear-device", () => ({ clearAccountDataOnDevice: mocks.clear }));

const NOTE = "This is a test account, so this isn't available here.";
const assign = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: { assign } });
  mocks.signOut.mockResolvedValue(undefined);
  mocks.clear.mockResolvedValue(undefined);
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  vi.resetAllMocks();
});

async function confirmDeletion(): Promise<void> {
  render(<DeleteStep fresh signInAgain={<p>sign in again</p>} />);
  fireEvent.click(screen.getByRole("checkbox"));
  await act(async () => {
    fireEvent.click(screen.getByTestId("delete-confirm"));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

describe("[P5-13] Delete my account: the last confirm", () => {
  it("[P5-13] W7: the review account sees the test-account note; it stays signed in, on the page", async () => {
    mocks.action.mockResolvedValue({ ok: false, error: { code: "FORBIDDEN", message: NOTE } });
    await confirmDeletion();
    expect(mocks.action).toHaveBeenCalledExactlyOnceWith({ understood: true });
    expect(screen.getByTestId("delete-error")).toHaveTextContent(NOTE);
    expect(screen.queryByText("sign in again")).toBeNull();
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("[P5-13] a customer's deletion clears the device, signs out and opens the last page", async () => {
    mocks.action.mockResolvedValue({ ok: true, data: { status: "started" } });
    await confirmDeletion();
    expect(mocks.clear).toHaveBeenCalledOnce();
    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(assign).toHaveBeenCalledExactlyOnceWith(DELETED_PATH);
  });
});
