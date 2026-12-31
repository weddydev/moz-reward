// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const inviteCode = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ inviteCodeAction: inviteCode, saveReferralSettingsAction: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/shops/abc" }));

const props = {
  shopId: "0193d1c4-0000-7000-8000-000000000000",
  shopName: "Bean There",
  shopCode: "ABC234",
  origin: "https://moz.example",
  bonusGold: 50,
};

async function renderCard(code: string | null): Promise<void> {
  const { InviteCard } = await import("./InviteCard");
  render(<InviteCard {...props} code={code} />);
}

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  inviteCode.mockReset();
  writeText.mockReset();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
});
afterEach(() => {
  cleanup();
});

describe("[P3-11] invite card", () => {
  it("names the bonus; without a code yet, asks for one and then shows the member's link", async () => {
    inviteCode.mockResolvedValue({ ok: true, data: { code: "ABCDEFGH23" } });
    await renderCard(null);
    expect(screen.getByTestId("invite-bonus").textContent).toBe(
      "You and your friend each get 50 gold when their first visit is approved.",
    );
    expect(screen.queryByTestId("invite-link")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-get"));
    });
    expect(inviteCode).toHaveBeenCalledWith({ shopId: props.shopId });
    expect(screen.getByTestId("invite-link").textContent).toBe(
      "https://moz.example/s/ABC234?ref=ABCDEFGH23",
    );
  });

  it("[P3-14] a session that ended says so with a Sign in link back to this page (QA Q3)", async () => {
    inviteCode.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
    });
    await renderCard(null);
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-get"));
    });
    expect(screen.getByTestId("invite-status").textContent).toBe(
      "Please sign in to continue. Sign in",
    );
    expect(screen.getByTestId("invite-sign-in").getAttribute("href")).toBe(
      "/sign-in?returnTo=%2Fshops%2Fabc",
    );
  });

  it("says why when the code can't be had (left the shop meanwhile), and keeps the button", async () => {
    inviteCode.mockResolvedValue({
      ok: false,
      error: { code: "NOT_FOUND", message: "Not found." },
    });
    await renderCard(null);
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-get"));
    });
    expect(screen.getByTestId("invite-status").textContent).toBe("Not found.");
    expect(screen.getByTestId("invite-get")).toBeTruthy();
  });

  it("copies the link; without a share sheet there is no Share button; a refused copy says how else to copy", async () => {
    writeText.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    writeText.mockRejectedValueOnce(new Error("denied"));
    await renderCard("ABCDEFGH23");
    expect(screen.queryByTestId("invite-share")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-copy"));
    });
    expect(writeText).toHaveBeenCalledWith("https://moz.example/s/ABC234?ref=ABCDEFGH23");
    expect(screen.getByTestId("invite-status").textContent).toBe("Link copied.");
    // W6: pressed again, the line stays as it is, so it is said again for a screen reader.
    const said = vi.fn();
    document.addEventListener("say", said);
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-copy"));
    });
    document.removeEventListener("say", said);
    expect(said).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-copy"));
    });
    expect(screen.getByTestId("invite-status").textContent).toBe(
      "Couldn't copy. Press and hold the link to copy it.",
    );
  });

  it("shares through the system sheet when there is one; closing the sheet says nothing", async () => {
    const share = vi
      .fn<(data: ShareData) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new DOMException("closed", "AbortError"));
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    await renderCard("ABCDEFGH23");
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-share"));
    });
    expect(share).toHaveBeenCalledWith({
      title: "Bean There",
      text: "Join me at Bean There on Moz Rewards: we each get 50 gold after your first visit.",
      url: "https://moz.example/s/ABC234?ref=ABCDEFGH23",
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-share"));
    });
    expect(screen.getByTestId("invite-status").textContent).toBe("");
  });
});
