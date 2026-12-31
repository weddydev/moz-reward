// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AGE_MESSAGES } from "@/lib/age";
import type { JoinAsks } from "@/lib/join-asks";
import { JoinSheet } from "./JoinSheet";

const join = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("./actions", () => ({ joinShopAction: join }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/ui/sheet-history", async (original) => ({
  ...(await original<object>()),
  leaveSheets: () => Promise.resolve(),
}));

const NEW_UK: JoinAsks = {
  needsProfile: true,
  termsVersion: "2026-12-29",
  age: "over13",
  refusal: null,
};
const KNOWN: JoinAsks = { needsProfile: false, termsVersion: null, age: "none", refusal: null };

function show(asks: JoinAsks): void {
  render(
    <JoinSheet
      shopCode="ABC123"
      shopName="Brew & Bloom"
      asks={asks}
      today={{ year: 2026, month: 12 }}
      consent={{
        version: "1",
        question: "Get offers?",
        details: "In the app.",
        shopName: "Brew & Bloom",
      }}
      open
      onOpenChange={vi.fn()}
    />,
  );
}

const refuse = (code: string, message: string, fieldErrors?: Record<string, string[]>): void => {
  join.mockResolvedValueOnce({ ok: false, error: { code, message, fieldErrors } });
};
const sent = (n = 0): Record<string, unknown> => join.mock.calls[n]?.[0] as Record<string, unknown>;

async function press(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId("join-submit"));
    await Promise.resolve();
  });
}
/** The answer to "is that right?": the button takes it once the double tap guard is over. */
async function pressYes(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("join-submit")).not.toHaveAttribute("aria-disabled", "true");
  });
  await press();
}
function fillProfile(phone = "07400 123456"): void {
  fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: "Asha Patel" } });
  fireEvent.change(screen.getByLabelText(/obile number/), { target: { value: phone } });
}
function born(month: number, year: number): void {
  fireEvent.change(screen.getByTestId("age-month"), { target: { value: String(month) } });
  fireEvent.change(screen.getByTestId("age-year"), { target: { value: String(year) } });
}

beforeAll(() => {
  // jsdom: the overlay only needs these to exist.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    (q: string) =>
      ({
        matches: false,
        media: q,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
beforeEach(() => {
  join.mockReset();
  join.mockResolvedValue({
    ok: true,
    data: { shopId: "s1", membershipId: "m1", firstJoin: true },
  });
  router.push.mockReset();
  router.refresh.mockReset();
});
afterEach(cleanup);

describe("[IC-4] the join sheet asks for the terms", () => {
  it("an unticked box with links that open in a new tab; nothing is sent without it", async () => {
    show(NEW_UK);
    expect(screen.getByTestId("join-terms")).not.toBeChecked();
    for (const [name, href] of [
      ["Terms of Use", "/terms"],
      ["Privacy Policy", "/privacy"],
    ] as const) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
    }
    fillProfile();
    fireEvent.click(screen.getByTestId("join-over13"));
    await press();
    expect(screen.getByText("Please agree to the Terms of Use to join.")).toBeInTheDocument();
    expect(screen.getByTestId("join-terms")).toHaveFocus();
    expect(join).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("join-terms"));
    await press();
    expect(sent()).toMatchObject({
      termsVersion: "2026-12-29",
      born: null,
      profile: { over13: true, phone: "07400 123456" },
    });
    expect(router.push).toHaveBeenCalledWith("/shops/s1?welcome=1");
  });

  it("a customer who agreed before sees no box, and the join sends no version", async () => {
    show(KNOWN);
    expect(screen.queryByTestId("join-terms")).toBeNull();
    expect(screen.getByText("One question, then you can start collecting.")).toBeInTheDocument();
    await press();
    expect(sent()).toMatchObject({ termsVersion: null, born: null, profile: null });
  });

  it("a changed wording unticks both boxes and fetches the new text", async () => {
    refuse("CONFLICT", "The wording has just changed.");
    show({ ...KNOWN, termsVersion: "2026-12-29" });
    fireEvent.click(screen.getByTestId("join-terms"));
    fireEvent.click(screen.getByTestId("join-marketing"));
    await press();
    expect(screen.getByTestId("join-terms")).not.toBeChecked();
    expect(screen.getByTestId("join-marketing")).not.toBeChecked();
    expect(router.refresh).toHaveBeenCalledOnce();
  });
});

describe("[P5-14] W6: a shop that stopped taking members", () => {
  it("the form keeps what was typed but can't be edited; the button only closes the sheet", async () => {
    refuse("FORBIDDEN", "This shop isn't taking new members right now.");
    show(NEW_UK);
    fillProfile();
    fireEvent.click(screen.getByTestId("join-over13"));
    fireEvent.click(screen.getByTestId("join-terms"));
    expect(screen.getByLabelText(/Full name/)).toBeEnabled();
    expect(document.querySelector("[data-locked]")).toBeNull();
    screen.getByTestId("join-terms").focus();
    await press();
    // The field that had the focus is locked now: the one button left takes it.
    expect(screen.getByTestId("join-submit")).toHaveFocus();
    expect(screen.getByTestId("join-error")).toHaveTextContent("isn't taking new members");
    expect(screen.getByLabelText(/Full name/)).toHaveValue("Asha Patel");
    const form = screen.getByTestId("join-form");
    const controls = [...form.querySelectorAll("input, select")];
    expect(controls.length).toBeGreaterThan(5);
    for (const c of controls) expect(c).toBeDisabled();
    // …and they look it: the ticked boxes dim with the fields (molten.css `fieldset[data-locked]`).
    expect(form.querySelector("fieldset")).toHaveAttribute("data-locked");
    expect(screen.getByTestId("join-submit")).toHaveTextContent("Close");
    expect(screen.getByTestId("join-submit")).toBeEnabled();
  });

  it("a refusal the customer can put right leaves the form open", async () => {
    refuse("VALIDATION", "Please check the form.", {
      "profile.phone": ["Enter a UK mobile number."],
    });
    show(NEW_UK);
    fillProfile("+33 6 12 34 56 78");
    fireEvent.click(screen.getByTestId("join-over13"));
    fireEvent.click(screen.getByTestId("join-terms"));
    await press();
    expect(screen.getByLabelText(/obile number/)).toBeEnabled();
  });
});

describe("[IC-4] the join sheet asks for 18+", () => {
  const ABROAD: JoinAsks = { ...NEW_UK, age: "adult", termsVersion: null };

  it("a shop abroad: month and year instead of the 13+ box, a neutral double-check, then the join", async () => {
    show(ABROAD);
    expect(screen.queryByTestId("join-over13")).toBeNull();
    fillProfile("050 123 4567");
    await press();
    expect(screen.getByText(AGE_MESSAGES.invalid)).toBeInTheDocument();
    expect(screen.getByTestId("age-month")).toHaveFocus();
    born(1, 1990);
    await press();
    expect(screen.getByTestId("age-double-check")).toHaveTextContent(
      "January 1990, is that right?",
    );
    expect(join).not.toHaveBeenCalled();
    await pressYes();
    expect(sent()["born"]).toEqual({ month: 1, year: 1990 });
    expect(sent()["profile"]).not.toHaveProperty("over13");
  });

  it("a double tap on Join doesn't answer the double-check", async () => {
    show({ ...KNOWN, age: "adult" });
    born(1, 1990);
    await press();
    await press();
    expect(screen.getByTestId("age-double-check")).toBeInTheDocument();
    expect(join).not.toHaveBeenCalled();
  });

  it("Change, or another month, goes back to the question", async () => {
    show({ ...KNOWN, age: "adult" });
    born(1, 1990);
    await press();
    fireEvent.click(screen.getByTestId("age-change"));
    expect(screen.queryByTestId("age-double-check")).toBeNull();
    await press();
    fireEvent.change(screen.getByTestId("age-month"), { target: { value: "2" } });
    expect(screen.queryByTestId("age-double-check")).toBeNull();
    expect(join).not.toHaveBeenCalled();
  });

  it("a number from outside the UK at a UK shop brings the question up and keeps what was typed", async () => {
    refuse("VALIDATION", "Please check the form.", { born: [AGE_MESSAGES.invalid] });
    show({ ...NEW_UK, termsVersion: null });
    fillProfile("+966 50 123 4567");
    fireEvent.click(screen.getByTestId("join-over13"));
    await press();
    expect(screen.queryByTestId("join-over13")).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("age-month")).toHaveFocus();
    });
    expect(screen.getByLabelText(/Full name/)).toHaveValue("Asha Patel");
    born(1, 1990);
    await press();
    await pressYes();
    expect(sent(1)["born"]).toEqual({ month: 1, year: 1990 });
  });

  it("says what is kept: nothing of a new account's, 12 months for a customer's", () => {
    show(ABROAD);
    expect(screen.getByTestId("age-kept")).toHaveTextContent(AGE_MESSAGES.keptNothingUnder18);
    expect(screen.getByTestId("age-kept")).not.toHaveTextContent("12 months");
    cleanup();
    show({ ...KNOWN, age: "adult" });
    expect(screen.getByTestId("age-kept")).toHaveTextContent(AGE_MESSAGES.keptUnder18);
  });

  it("a refused new account: the words, that nothing was kept, and the way to delete the account", async () => {
    const words = AGE_MESSAGES.joinShop("SA");
    refuse("FORBIDDEN", words, { born: [words] });
    show(ABROAD);
    fillProfile("050 123 4567");
    born(1, 2012);
    await press();
    screen.getByTestId("age-year").focus();
    await pressYes();
    expect(screen.getByTestId("join-submit")).toHaveFocus();
    const refused = screen.getByTestId("join-age-refused");
    expect(refused).toHaveTextContent(words);
    expect(refused).toHaveTextContent(AGE_MESSAGES.nothingKept);
    expect(screen.getByRole("link", { name: "Delete your account" })).toHaveAttribute(
      "href",
      "/delete-account",
    );
    expect(screen.queryByTestId("join-form")).toBeNull();
    expect(screen.queryByTestId("join-error")).toBeNull();
    expect(screen.getByTestId("join-submit")).toHaveTextContent("Close");
  });

  it("a locked account sees the refusal, not the question, and nothing about a new account", () => {
    show({ ...KNOWN, age: "locked", refusal: AGE_MESSAGES.joinShop("SA") });
    expect(screen.getByTestId("join-age-refused")).toHaveTextContent(AGE_MESSAGES.joinShop("SA"));
    expect(screen.getByTestId("join-age-refused")).not.toHaveTextContent(AGE_MESSAGES.nothingKept);
    expect(screen.queryByTestId("age-month")).toBeNull();
    expect(screen.getByTestId("join-submit")).toHaveTextContent("Close");
  });
});
