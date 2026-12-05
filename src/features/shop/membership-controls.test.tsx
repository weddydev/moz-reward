// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mute = vi.hoisted(() => vi.fn());

vi.mock("./actions", () => ({ setShopMutedAction: mute, leaveShopAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
// jsdom has no matchMedia; the leave confirm asks it whether to be a sheet or a modal.
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}));

type Answer =
  { ok: true; data: { muted: boolean } } | { ok: false; error: { code: string; message: string } };

function deferred(): { promise: Promise<Answer>; resolve: (a: Answer) => void } {
  let resolve!: (a: Answer) => void;
  const promise = new Promise<Answer>((r) => (resolve = r));
  return { promise, resolve };
}

async function renderControls(muted: boolean): Promise<{ row: HTMLElement; toggle: HTMLElement }> {
  const { MembershipControls } = await import("./MembershipControls");
  render(
    <MembershipControls
      shopId="shop-1"
      shopName="Bean There"
      muted={muted}
      restoreBy="19 Dec 2026"
    />,
  );
  return { row: screen.getByTestId("shop-mute"), toggle: await screen.findByRole("switch") };
}

beforeEach(() => mute.mockReset());
afterEach(() => {
  cleanup();
});

describe("[P1-09] mute: the row says when its save has settled (P2-C close, KI-324)", () => {
  it("[P1-09] busy while the save is in flight, not busy once it is saved", async () => {
    const answer = deferred();
    mute.mockReturnValue(answer.promise);
    const { row, toggle } = await renderControls(false);
    expect(row.getAttribute("aria-busy")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(row.getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      answer.resolve({ ok: true, data: { muted: true } });
    });
    expect(row.getAttribute("aria-busy")).toBe("false");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByTestId("shop-mute-error")).toBeNull();
  });

  it("[P1-09] a refused save: the switch goes back, the reason shows, and only then is the row settled", async () => {
    const answer = deferred();
    mute.mockReturnValue(answer.promise);
    const { row, toggle } = await renderControls(true);
    fireEvent.click(toggle);
    expect(row.getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      answer.resolve({
        ok: false,
        error: { code: "UNAVAILABLE", message: "This is briefly unavailable." },
      });
    });
    expect(row.getAttribute("aria-busy")).toBe("false");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("shop-mute-error").textContent).toBe("This is briefly unavailable.");
  });

  it("[P1-09] a second tap while the first save is in flight: busy until the last one settles", async () => {
    const first = deferred();
    const second = deferred();
    mute.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { row, toggle } = await renderControls(false);
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await act(async () => {
      first.resolve({ ok: true, data: { muted: true } });
    });
    expect(row.getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      second.resolve({ ok: true, data: { muted: false } });
    });
    expect(row.getAttribute("aria-busy")).toBe("false");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});
