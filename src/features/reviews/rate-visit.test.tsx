// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RateVisit, rateReceipt } from "./RateVisit";

// The sheet itself is review-sheet.test.tsx's: here only whether it is open, and its ✕.
vi.mock("./ReviewSheet", () => ({
  default: ({
    open,
    receiptId,
    onClose,
  }: {
    open: boolean;
    receiptId: string | null;
    onClose: () => void;
  }) =>
    open ? (
      <div role="dialog" data-receipt={receiptId ?? ""}>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));

const SHOP = { id: "shop-1", name: "Brew & Bloom", placeId: null };
const rateVisit = (autoOpen = false) =>
  render(<RateVisit shop={SHOP} userId="u1" aiHelp={false} autoOpen={autoOpen} />);
const sheet = () => screen.findByRole("dialog");
const where = () => `${window.location.pathname}${window.location.search}`;

beforeEach(() => {
  window.history.replaceState(null, "", "/shops/abc");
});
afterEach(() => {
  cleanup();
});

it("[P3-14] Back with the sheet open closes the sheet and stays on the shop page (FOLLOWUPS #185)", async () => {
  rateVisit();
  const before = window.history.length;
  fireEvent.click(screen.getByRole("button", { name: "Rate your visit" }));
  await sheet();
  expect(window.history.length).toBe(before + 1);
  // A refresh now reopens it (#184's draft comes back with it).
  expect(where()).toBe("/shops/abc?rate=1");
  act(() => {
    window.history.back();
  });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(where()).toBe("/shops/abc");
});

it("[P3-14] the ✕ takes the sheet's entry away too, so Back then leaves the page as before", async () => {
  rateVisit();
  fireEvent.click(screen.getByRole("button", { name: "Rate your visit" }));
  fireEvent.click(await screen.findByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => {
    expect(where()).toBe("/shops/abc");
  });
  // Opened again: one entry again, not two.
  const before = window.history.length;
  fireEvent.click(screen.getByRole("button", { name: "Rate your visit" }));
  await sheet();
  expect(where()).toBe("/shops/abc?rate=1");
  expect(window.history.length).toBeLessThanOrEqual(before + 1);
});

it("[P3-14] arrived with ?rate=1: open, and Back lands on the shop page without it", async () => {
  window.history.replaceState(null, "", "/shops/abc?rate=1&from=landing");
  rateVisit(true);
  await sheet();
  await waitFor(() => {
    expect(where()).toBe("/shops/abc?from=landing&rate=1");
  });
  expect(window.history.state).toMatchObject({ mozRateSheet: true });
  act(() => {
    window.history.back();
  });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(where()).toBe("/shops/abc?from=landing");
});

it("[P3-14] a refresh on the sheet's own entry reopens it without adding another entry", async () => {
  window.history.replaceState({ mozRateSheet: true }, "", "/shops/abc?rate=1");
  const before = window.history.length;
  rateVisit(true);
  await sheet();
  await new Promise((r) => setTimeout(r, 10));
  expect(window.history.length).toBe(before);
  expect(where()).toBe("/shops/abc?rate=1");
});

it("[P3-14] opened from a receipt: Back closes it too; the address gets no ?rate=1 (a refresh can't lose the receipt)", async () => {
  rateVisit();
  act(() => {
    rateReceipt("r-1");
  });
  expect((await sheet()).dataset.receipt).toBe("r-1");
  expect(where()).toBe("/shops/abc");
  act(() => {
    window.history.back();
  });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
