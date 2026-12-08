// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverCard, fetchCardFile, shareCardUrl } from "./deliver";
import { SHARE_CARD_COPY, ShareCardButton } from "./ShareCardButton";

vi.mock("next/navigation", () => ({ usePathname: () => "/me" }));

/**
 * P3-12 share fallback (DESIGN §11): Web Share with files where `canShare({ files })` says yes, else a download; a
 * closed share sheet says nothing and downloads nothing; any other share failure still gets the customer the card.
 */
const png = (): Response =>
  new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }), {
    status: 200,
    headers: { "Content-Type": "image/png" },
  });
const file = (): File =>
  new File([new Uint8Array([1])], "moz-rewards-recap-portrait.png", { type: "image/png" });
const abort = (): DOMException => new DOMException("Share canceled", "AbortError");

describe("[P3-12] share cards: share or download", () => {
  it("shares the file when the browser can share files", async () => {
    const share = vi.fn(async () => undefined);
    const download = vi.fn();
    const f = file();
    expect(await deliverCard(f, { share, canShare: () => true }, download)).toBe("shared");
    expect(share).toHaveBeenCalledWith({ files: [f], title: "Moz Rewards" });
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    ["canShare says no", { share: vi.fn(), canShare: () => false }],
    ["no canShare (older Safari)", { share: vi.fn() }],
    ["no Web Share at all", {}],
    [
      "canShare throws",
      {
        share: vi.fn(),
        canShare: () => {
          throw new TypeError("files");
        },
      },
    ],
  ])("downloads when %s", async (_, nav) => {
    const download = vi.fn();
    const f = file();
    expect(await deliverCard(f, nav, download)).toBe("downloaded");
    expect(download).toHaveBeenCalledWith(f);
    if ("share" in nav) expect(nav.share).not.toHaveBeenCalled();
  });

  it("a cancelled share sheet is not an error: nothing downloads", async () => {
    const download = vi.fn();
    const nav = { share: vi.fn(async () => Promise.reject(abort())), canShare: () => true };
    expect(await deliverCard(file(), nav, download)).toBe("cancelled");
    expect(download).not.toHaveBeenCalled();
  });

  it("any other share failure (the gesture expired) falls back to the download", async () => {
    const download = vi.fn();
    const nav = {
      share: vi.fn(async () => Promise.reject(new DOMException("no gesture", "NotAllowedError"))),
      canShare: () => true,
    };
    expect(await deliverCard(file(), nav, download)).toBe("downloaded");
    expect(download).toHaveBeenCalledOnce();
  });

  it("fetches the card's URL and names the file for its kind and size; refuses a non-PNG answer", async () => {
    expect(shareCardUrl("reward", "a/b", "story")).toBe(
      "/api/me/share-cards/reward/a%2Fb?size=story",
    );
    const ok = vi.fn(async () => png());
    const f = await fetchCardFile("recap", "2026-11", "story", ok);
    expect(ok).toHaveBeenCalledWith("/api/me/share-cards/recap/2026-11?size=story", {
      credentials: "same-origin",
    });
    expect(f.name).toBe("moz-rewards-recap-story.png");
    expect(f.type).toBe("image/png");
    const missing = vi.fn(async () =>
      Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
    );
    await expect(
      fetchCardFile("recap", "2026-11", "story", missing as unknown as typeof fetch),
    ).rejects.toThrow("share card 404");
  });
});

describe("[P3-12] ShareCardButton", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchSpy = vi.fn(async () => png());
    vi.stubGlobal("fetch", fetchSpy);
    URL.createObjectURL = vi.fn(() => "blob:card");
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "share");
    Reflect.deleteProperty(navigator, "canShare");
  });

  it("warms the card on press and fetches it once; no Web Share → downloads and says so", async () => {
    const clicked = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    render(<ShareCardButton kind="recap" subject="2026-11" testId="share" />);
    const button = screen.getByTestId("share");
    fireEvent.pointerDown(button);
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    await screen.findByText(SHARE_CARD_COPY.downloaded);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(clicked).toHaveBeenCalledOnce();
  });

  it("[P3-14] hovering doesn't render a card; focus or press does (P3-D close review L7)", () => {
    render(<ShareCardButton kind="recap" subject="2026-11" testId="share" />);
    const button = screen.getByTestId("share");
    fireEvent.pointerEnter(button);
    fireEvent.pointerOver(button);
    expect(fetchSpy).not.toHaveBeenCalled();
    fireEvent.focus(button);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("a closed share sheet shows no message", async () => {
    const share = vi.fn(async () => Promise.reject(abort()));
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
    render(
      <ShareCardButton
        kind="ingot"
        subject="00000000-0000-4000-8000-000000000001"
        testId="share"
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("share"));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(share).toHaveBeenCalledOnce();
    expect(screen.getByTestId("share-note").textContent).toBe("");
  });

  it("[P3-14] a session that ended asks to sign in again, with a link back here, not 'couldn't make' (QA Q3)", async () => {
    fetchSpy.mockResolvedValueOnce(
      Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 }),
    );
    render(<ShareCardButton kind="recap" subject="2026-11" testId="share" />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("share"));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByTestId("share-note").textContent).toBe(
      `${SHARE_CARD_COPY.signedOut} Sign in`,
    );
    expect(screen.getByTestId("share-sign-in")).toHaveAttribute("href", "/sign-in?returnTo=%2Fme");
  });

  it("a card that can't be fetched says so, and the next press tries again", async () => {
    fetchSpy.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    render(
      <ShareCardButton
        kind="reward"
        subject="00000000-0000-4000-8000-000000000001"
        testId="share"
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("share"));
      await new Promise((r) => setTimeout(r, 0));
    });
    await screen.findByText(SHARE_CARD_COPY.failed);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await act(async () => {
      fireEvent.click(screen.getByTestId("share"));
      await new Promise((r) => setTimeout(r, 0));
    });
    await screen.findByText(SHARE_CARD_COPY.downloaded);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
