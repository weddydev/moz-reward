// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FEEDBACK_CHIPS } from "@/lib/feedback";
import { RateVisit, rateReceipt } from "./RateVisit";

// The sheet itself is review-sheet.test.tsx's: here only whether it is open, and its ✕.
vi.mock("./ReviewSheet", () => ({
  default: ({
    open,
    receiptId,
    askAge,
    onAgeRefused,
    onClose,
  }: {
    open: boolean;
    askAge: object | null;
    onAgeRefused: () => void;
    receiptId: string | null;
    onClose: () => void;
  }) =>
    open ? (
      <div role="dialog" data-receipt={receiptId ?? ""}>
        <button type="button" onClick={onClose}>
          Close
        </button>
        {askAge ? (
          <button type="button" onClick={onAgeRefused}>
            Answer under 18
          </button>
        ) : null}
      </div>
    ) : null,
}));

const SHOP = { id: "shop-1", name: "Brew & Bloom", placeId: null };
const RECEIPT = "0193a4b2-7c1d-7e2f-8a3b-4c5d6e7f8a9b";
const rateVisit = (autoOpen = false, autoReceiptId: string | null = null) =>
  render(
    <RateVisit
      shop={SHOP}
      chipList={FEEDBACK_CHIPS}
      userId="u1"
      aiHelp={false}
      autoOpen={autoOpen}
      autoReceiptId={autoReceiptId}
    />,
  );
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

it("[P3-14] opened from a receipt: the address carries it (a refresh reopens that receipt's sheet); Back closes it", async () => {
  rateVisit();
  act(() => {
    rateReceipt(RECEIPT);
  });
  expect((await sheet()).dataset.receipt).toBe(RECEIPT);
  expect(where()).toBe(`/shops/abc?rate=${RECEIPT}`);
  expect(window.history.state).toMatchObject({ mozRateSheet: true });
  act(() => {
    window.history.back();
  });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(where()).toBe("/shops/abc");
});

it("[P3-14] arrived with ?rate=<receipt> (a refresh): that receipt's sheet, and no second entry on its own entry", async () => {
  window.history.replaceState({ mozRateSheet: true }, "", `/shops/abc?rate=${RECEIPT}`);
  const before = window.history.length;
  rateVisit(true, RECEIPT);
  expect((await sheet()).dataset.receipt).toBe(RECEIPT);
  await new Promise((r) => setTimeout(r, 10));
  expect(window.history.length).toBe(before);
  expect(where()).toBe(`/shops/abc?rate=${RECEIPT}`);
});

it("[P3-14] arrived with ?rate=<receipt> on a fresh entry: Back lands on the shop page without it", async () => {
  window.history.replaceState(null, "", `/shops/abc?rate=${RECEIPT}`);
  rateVisit(true, RECEIPT);
  await sheet();
  await waitFor(() => {
    expect(window.history.state).toMatchObject({ mozRateSheet: true });
  });
  expect(where()).toBe(`/shops/abc?rate=${RECEIPT}`);
  act(() => {
    window.history.back();
  });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(where()).toBe("/shops/abc");
});

it("[P3-14] a ?rate= the page didn't honour (not the caller's receipt here) leaves the address and loses the sheet's mark", async () => {
  window.history.replaceState({ mozRateSheet: true }, "", `/shops/abc?rate=${RECEIPT}&from=x`);
  rateVisit(false);
  await waitFor(() => {
    expect(where()).toBe("/shops/abc?from=x");
  });
  expect(window.history.state).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  // The button still opens a fresh sheet with its own entry.
  fireEvent.click(screen.getByRole("button", { name: "Rate your visit" }));
  await sheet();
  expect(where()).toBe("/shops/abc?from=x&rate=1");
});

it("[P3-02] after an under-18 answer the open sheet keeps its message, and the next opening doesn't ask", async () => {
  render(
    <RateVisit
      shop={SHOP}
      chipList={FEEDBACK_CHIPS}
      userId="u1"
      aiHelp={false}
      askAge={{ month: 12, year: 2026 }}
      autoOpen={false}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Rate your visit" }));
  const answer = await screen.findByRole("button", { name: "Answer under 18" });
  fireEvent.click(answer);
  expect(screen.getByRole("button", { name: "Answer under 18" })).toBe(answer);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Rate your visit" }));
  await sheet();
  expect(screen.queryByRole("button", { name: "Answer under 18" })).toBeNull();
});
