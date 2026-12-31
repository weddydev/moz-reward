// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market/x",
}));
vi.mock("@/features/age/actions", () => ({ confirmAdultAction: vi.fn() }));
// The check's widget: a marker, and it hands a token at once (as the local bypass does).
vi.mock("@/components/security/Turnstile", () => ({
  Turnstile: ({ onToken }: { onToken: (t: string) => void }) => (
    <button
      type="button"
      data-testid="turnstile-mock"
      onClick={() => {
        onToken("tok");
      }}
    >
      check
    </button>
  ),
}));

const { RevealNumber } = await import("./RevealNumber");

const customer = (adult: boolean) =>
  ({ kind: "customer", adult, refusal: null, today: { year: 2026, month: 12 } }) as const;

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** P4-10 criterion 6: the security check and the 18+ sheet load when they're needed, not with the page. */
describe("[P4-10] RevealNumber loads the check and the 18+ sheet on demand", () => {
  beforeEach(() => {
    // jsdom has no matchMedia; the 18+ sheet asks it whether to be a sheet or a modal.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      if (!this.hasAttribute("open")) return;
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  });
  afterEach(() => {
    // Unmount first (KI-259): this hook runs before the setup file's cleanup, and an effect still pending
    // (the sheet's matchMedia subscription on a slow run) would otherwise flush with matchMedia unstubbed.
    cleanup();
    vi.unstubAllGlobals();
  });

  it("from the 6th reveal the check mounts, and its token runs the reveal", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        answer(429, {
          error: { code: "LIMIT", reason: "TURNSTILE_REQUIRED", message: "One quick check." },
        }),
      )
      .mockResolvedValueOnce(
        answer(200, { data: { e164: "+447700900123", display: "07700 900123" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<RevealNumber listingId="l1" viewer={customer(true)} hidden={false} />);
    expect(screen.queryByTestId("turnstile-mock")).toBeNull();
    fireEvent.click(screen.getByTestId("reveal-button"));
    expect(await screen.findByTestId("reveal-check")).toHaveTextContent("One quick check.");
    fireEvent.click(await screen.findByTestId("turnstile-mock"));
    expect(await screen.findByTestId("reveal-call")).toHaveTextContent("Call 07700 900123");
    const sent = (fetchMock.mock.calls[1] as [string, { body: string }])[1].body;
    expect(JSON.parse(sent)).toEqual({
      listingId: "l1",
      turnstileToken: "tok",
    });
  });

  it("[P5-14] Copy number pressed again: the line stays the same, so it is said again", async () => {
    const said = vi.fn();
    const hear = (e: Event): void => {
      said((e as CustomEvent<string>).detail);
    };
    document.addEventListener("say", hear);
    try {
      vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.resolve() } });
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            answer(200, { data: { e164: "+447700900123", display: "07700 900123" } }),
          ),
      );
      render(<RevealNumber listingId="l1" viewer={customer(true)} hidden={false} />);
      fireEvent.click(screen.getByTestId("reveal-button"));
      fireEvent.click(await screen.findByTestId("reveal-copy"));
      expect(await screen.findByTestId("reveal-copied")).toHaveTextContent("Number copied.");
      expect(said).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("reveal-copy"));
      await waitFor(() => {
        expect(said.mock.calls).toEqual([["Number copied."]]);
      });
    } finally {
      document.removeEventListener("say", hear);
    }
  });

  it("a customer not yet 18+ confirmed gets the age sheet on Reveal, without a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<RevealNumber listingId="l1" viewer={customer(false)} hidden={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerDown(screen.getByTestId("reveal-button"));
    fireEvent.click(screen.getByTestId("reveal-button"));
    expect(await screen.findByText("Confirm you're 18 or over")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
