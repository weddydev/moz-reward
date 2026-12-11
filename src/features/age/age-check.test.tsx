// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const confirmAdult = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ confirmAdultAction: confirmAdult, clearAgeRefusalAction: vi.fn() }));

const TODAY = { year: 2026, month: 12 };

async function renderForm(): Promise<{ onConfirmed: () => void; onRefused: () => void }> {
  const { AgeCheckForm } = await import("./AgeCheck");
  const onConfirmed = vi.fn();
  const onRefused = vi.fn();
  render(<AgeCheckForm today={TODAY} onConfirmed={onConfirmed} onRefused={onRefused} />);
  return { onConfirmed, onRefused };
}

/** Picks a month and year, then the double-check, then sends. */
async function answer(month: number, year: number): Promise<void> {
  fireEvent.change(screen.getByTestId("age-month"), { target: { value: String(month) } });
  fireEvent.change(screen.getByTestId("age-year"), { target: { value: String(year) } });
  fireEvent.click(screen.getByTestId("age-submit"));
  await act(async () => {
    fireEvent.click(screen.getByTestId("age-submit"));
    await Promise.resolve();
  });
}

beforeEach(() => {
  confirmAdult.mockReset();
});
afterEach(() => {
  cleanup();
});

describe("[P4-03] the 18+ question (§9 MUST 5, 7, 8)", () => {
  it("starts empty, says what is kept for both outcomes, and asks for a choice before anything is sent", async () => {
    await renderForm();
    expect(screen.getByTestId<HTMLSelectElement>("age-month").value).toBe("");
    expect(screen.getByTestId<HTMLSelectElement>("age-year").value).toBe("");
    expect(screen.getByTestId("age-kept").textContent).toContain(
      "We don't store your date of birth",
    );
    expect(screen.getByTestId("age-kept").textContent).toContain("for 12 months");
    fireEvent.click(screen.getByTestId("age-submit"));
    expect(screen.getByTestId("age-error").textContent).toBe(
      "Please choose the month and year you were born.",
    );
    expect(confirmAdult).not.toHaveBeenCalled();
  });

  it("asks the same neutral double-check for a passing and a failing answer, and Change goes back", async () => {
    await renderForm();
    for (const [month, year, words] of [
      [12, 2008, "December 2008, is that right?"],
      [1, 2009, "January 2009, is that right?"],
    ] as const) {
      fireEvent.change(screen.getByTestId("age-month"), { target: { value: String(month) } });
      fireEvent.change(screen.getByTestId("age-year"), { target: { value: String(year) } });
      fireEvent.click(screen.getByTestId("age-submit"));
      expect(screen.getByTestId("age-double-check").textContent).toBe(words);
      expect(screen.getByTestId("age-submit").textContent).toBe("Yes, that's right");
      fireEvent.click(screen.getByTestId("age-change"));
    }
    expect(confirmAdult).not.toHaveBeenCalled();
  });

  it("sends only the month and year; confirmed or already confirmed carries on", async () => {
    confirmAdult.mockResolvedValue({ ok: true, data: { outcome: "confirmed" } });
    const { onConfirmed } = await renderForm();
    await answer(12, 2008);
    expect(confirmAdult).toHaveBeenCalledWith({ month: 12, year: 2008 });
    expect(onConfirmed).toHaveBeenCalledOnce();
  });

  it("shows the under-18 message for under 18 and for a locked account", async () => {
    for (const outcome of ["under_18", "locked"]) {
      confirmAdult.mockResolvedValue({ ok: true, data: { outcome } });
      const { onRefused, onConfirmed } = await renderForm();
      await answer(1, 2009);
      expect(screen.getByTestId("age-under-18").textContent).toContain(
        "You can still browse listings.",
      );
      expect(onRefused).toHaveBeenCalledWith("under_18");
      expect(onConfirmed).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("tells an under-13 they can't use the app and where to delete the account", async () => {
    confirmAdult.mockResolvedValue({ ok: true, data: { outcome: "under_13" } });
    const { onRefused } = await renderForm();
    await answer(6, 2016);
    const message = screen.getByTestId("age-under-13");
    expect(message.textContent).toContain("Moz Rewards is for people aged 13 or over.");
    expect(message.querySelector("a")?.getAttribute("href")).toBe("/delete-account");
    expect(onRefused).toHaveBeenCalledWith("under_13");
  });

  it("shows the server's words when the answer is refused, and stays on the question", async () => {
    confirmAdult.mockResolvedValue({
      ok: false,
      error: { code: "RATE_LIMITED", message: "Too many tries. Please wait a moment." },
    });
    await renderForm();
    await answer(12, 2008);
    expect(screen.getByTestId("age-error").textContent).toBe(
      "Too many tries. Please wait a moment.",
    );
    expect(screen.getByTestId("age-month")).toBeTruthy();
  });
});
