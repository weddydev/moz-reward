// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type BannerTemplateTexts, CONTENT_SETTING_DEFAULTS } from "@/lib/content-settings";

const actions = vi.hoisted(() => ({
  endOfferEarlyAction: vi.fn(),
  createOfferAction: vi.fn(),
  updateOfferAction: vi.fn(),
  publishOfferAction: vi.fn(),
  deleteDraftOfferAction: vi.fn(),
  renderBannerAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("@/features/offers-feed/actions", () => ({ saveOfferAction: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/dashboard/offers",
}));

const { OffersBoard } = await import("./OffersBoard");
const { OfferEditor } = await import("./OfferEditor");

const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const row = (id: string, phase: "running" | "scheduled" | "draft" | "ended" | "removed") => ({
  id,
  kind: "shop" as const,
  title: `Offer ${id}`,
  phase,
  startsAt: "2026-12-04T09:00:00Z",
  endsAt: "2026-12-12T00:00:00Z",
  endedAt: null,
  claimedCount: 3,
  stockLimit: 50,
  bannerUrl: null,
});
const OFFERS = [row("a", "running"), row("b", "scheduled"), row("c", "draft"), row("d", "removed")];
const OPEN = { offer: null, drop: null };

const editor = (
  bannerTexts: BannerTemplateTexts = CONTENT_SETTING_DEFAULTS.banner_template_texts,
): React.JSX.Element => (
  <OfferEditor
    shopId={SHOP}
    shop={{ name: "Brew & Bloom Café", logoUrl: null, town: "Camden", category: "cafe" }}
    bannerTexts={bannerTexts}
    offer={null}
    source={null}
    nowIso="2026-12-04T10:00:00Z"
    canManage
    dropTakenToday={false}
    locks={OPEN}
  />
);

beforeAll(() => {
  // jsdom: the tabs and the liquid controls only need these to exist.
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
  Element.prototype.scrollIntoView = () => undefined;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
  refresh.mockReset();
});

describe("[P3-04] Offers page", () => {
  it("[P3-04] lists the tab's offers with claims, and counts every tab (removed sits under Ended)", () => {
    render(
      <OffersBoard shopId={SHOP} tab="live" offers={OFFERS} canManage repost={null} locks={OPEN} />,
    );
    const list = screen.getByTestId("offers-list");
    expect(
      within(list)
        .getAllByTestId("offer-row")
        .map((r) => r.dataset["offerId"]),
    ).toEqual(["a"]);
    expect(within(list).getByText("3 claimed of 50")).toBeTruthy();
    expect(screen.getByTestId("offers-new").getAttribute("href")).toBe("/dashboard/offers/new");
  });

  it("[P3-04] the Ended tab from the URL shows ended and removed offers, without End early", () => {
    render(
      <OffersBoard
        shopId={SHOP}
        tab="ended"
        offers={OFFERS}
        canManage
        repost={null}
        locks={OPEN}
      />,
    );
    const rows = screen.getAllByTestId("offer-row");
    expect(rows.map((r) => r.dataset["offerId"])).toEqual(["d"]);
    expect(screen.queryByTestId("offer-end-early")).toBeNull();
  });

  it("[P3-04] a reader without the permission gets no New offer, no Re-post and no End early", () => {
    render(
      <OffersBoard
        shopId={SHOP}
        tab="live"
        offers={OFFERS}
        canManage={false}
        repost={{ id: "y", title: "Yesterday" }}
        locks={OPEN}
      />,
    );
    expect(screen.queryByTestId("offers-new")).toBeNull();
    expect(screen.queryByTestId("offers-repost")).toBeNull();
    expect(screen.queryByTestId("offer-end-early")).toBeNull();
    expect(screen.getByTestId("offers-read-only")).toBeTruthy();
  });

  it("[P3-04] Re-post opens a prefilled form; a paused plan hides it and says why", () => {
    const { unmount } = render(
      <OffersBoard
        shopId={SHOP}
        tab="live"
        offers={[]}
        canManage
        repost={{ id: "y1", title: "Yesterday's Drop" }}
        locks={OPEN}
      />,
    );
    expect(screen.getByTestId("offers-repost-open").getAttribute("href")).toBe(
      "/dashboard/offers/new?from=y1",
    );
    unmount();
    const reason = "Your plan has lapsed, so changes are paused.";
    render(
      <OffersBoard
        shopId={SHOP}
        tab="live"
        offers={[]}
        canManage
        repost={{ id: "y1", title: "Yesterday's Drop" }}
        locks={{ offer: reason, drop: reason }}
      />,
    );
    expect(screen.queryByTestId("offers-repost")).toBeNull();
    expect(screen.queryByTestId("offers-new")).toBeNull();
    expect(screen.getByTestId("plan-lock").textContent).toContain(reason);
  });

  it("[P3-04] End early asks first, then ends the offer and refreshes the list", async () => {
    actions.endOfferEarlyAction.mockResolvedValue({
      ok: true,
      data: { offerId: "a", status: "ended" },
    });
    render(
      <OffersBoard shopId={SHOP} tab="live" offers={OFFERS} canManage repost={null} locks={OPEN} />,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("offer-end-early"));
      await Promise.resolve();
    });
    expect(actions.endOfferEarlyAction).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId("offer-end-confirm"));
      await Promise.resolve();
    });
    expect(actions.endOfferEarlyAction).toHaveBeenCalledWith({ shopId: SHOP, offerId: "a" });
    expect(refresh).toHaveBeenCalled();
  });

  it("[P3-04] keeping the offer running returns focus to its End early button", async () => {
    render(
      <OffersBoard shopId={SHOP} tab="live" offers={OFFERS} canManage repost={null} locks={OPEN} />,
    );
    const button = screen.getByTestId("offer-end-early");
    button.focus();
    fireEvent.click(button);
    fireEvent.click(screen.getByText("Keep it running"));
    await waitFor(() => {
      expect(button).toHaveFocus();
    });
  });
});

describe("[P3-04] Offer editor", () => {
  it("[P3-04] a refused publish makes no banner and goes to the first field to change", async () => {
    render(editor());
    fireEvent.change(screen.getByTestId("offer-title"), { target: { value: "x".repeat(61) } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("offer-publish"));
      await Promise.resolve();
    });
    expect(actions.renderBannerAction).not.toHaveBeenCalled();
    expect(screen.getByTestId("offer-title")).toHaveFocus();
    expect(screen.getByText("Use 60 characters or fewer.")).toBeTruthy();
    expect(screen.getByText("Add a description.")).toBeTruthy();
  });

  it("[P3-04] templates and colours are one tab stop each; the arrow keys choose", () => {
    render(editor());
    const tiles = screen.getAllByTestId("banner-template");
    const stops = (els: HTMLElement[]) => els.map((b) => b.tabIndex);
    expect(stops(tiles)).toEqual([0, -1, -1, -1, -1, -1]);
    tiles[0]?.focus();
    fireEvent.keyDown(tiles[0] as HTMLElement, { key: "ArrowLeft" });
    expect(tiles[5]).toHaveFocus();
    expect(tiles[5]).toBeChecked();
    expect(stops(tiles)).toEqual([-1, -1, -1, -1, -1, 0]);
    const colours = screen.getAllByTestId("banner-colour");
    colours[0]?.focus();
    fireEvent.keyDown(colours[0] as HTMLElement, { key: "ArrowDown" });
    expect(colours[1]).toBeChecked();
    expect(stops(colours).filter((t) => t === 0)).toHaveLength(1);
  });

  it("[P4-09] tile names and the headline's placeholder come from banner_template_texts", () => {
    const texts: BannerTemplateTexts = {
      ...CONTENT_SETTING_DEFAULTS.banner_template_texts,
      molten: { name: "Golden pour", headline: "Fresh from the oven" },
      ribbon: { name: "Gift bow", headline: "A treat on us" },
    };
    render(editor(texts));
    const tiles = screen.getAllByTestId("banner-template");
    expect(tiles.map((t) => t.getAttribute("aria-label"))).toEqual([
      "Golden pour",
      "Vault",
      "Gold bars",
      "Crown",
      "Sparkle",
      "Gift bow",
    ]);
    const headline = within(screen.getByTestId("banner-overlay")).getByLabelText("Headline");
    expect(headline).toHaveAttribute("placeholder", "Fresh from the oven");
    expect(headline).toHaveValue("");
    fireEvent.click(tiles[5] as HTMLElement);
    expect(within(screen.getByTestId("banner-overlay")).getByLabelText("Headline")).toHaveAttribute(
      "placeholder",
      "A treat on us",
    );
  });
});

/**
 * KI-137 (CI 47229407540, Linux WebKit webkit + iphone14, offers.spec "staff need the owner's permission"): the
 * editor's segment streams in and hydrates after the root's `data-hydrated`, so a title typed before that was put
 * back to its empty state and the Publish click had no handler yet (no banner render was ever requested). The form
 * is disabled until React owns it and marked `data-hydrating`, which the E2E `hydrated()` wait and `fill()` honour.
 */
describe("[P3-04] Offer editor before hydration (KI-137)", () => {
  it("[P3-04] the server HTML disables the form and its buttons and marks it data-hydrating", () => {
    const html = renderToString(editor());
    const gate = html.match(/<fieldset[^>]*data-offer-form[^>]*>/)?.[0] ?? "";
    expect(gate).toContain('disabled=""');
    expect(gate).toContain('data-hydrating=""');
    const inside = html.slice(html.indexOf(gate));
    expect(inside).toContain('data-testid="offer-title"');
    expect(inside).toContain('data-testid="offer-publish"');
  });

  it("[P3-04] once hydrated the title is enabled and nothing carries the marker", () => {
    const { container } = render(editor());
    expect(screen.getByTestId("offer-title")).toBeEnabled();
    expect(screen.getByTestId("offer-publish")).toBeEnabled();
    expect(container.querySelector("[data-hydrating]")).toBeNull();
  });
});

describe("[DI-03] the offer form at a non-UK shop", () => {
  const form = (kind: "shop" | "daily_drop", country?: string): React.JSX.Element => (
    <OfferEditor
      shopId={SHOP}
      shop={{ name: "Qahwa House", logoUrl: null, town: "Riyadh", category: "cafe" }}
      bannerTexts={CONTENT_SETTING_DEFAULTS.banner_template_texts}
      offer={null}
      source={{
        kind,
        title: "Free dates",
        description: "With any coffee.",
        terms: null,
        startsAt: "2026-12-23T06:00:00.000Z",
        endsAt: "2026-12-30T20:59:00.000Z",
        audience: "all",
        audienceSegment: null,
        ageRestricted: false,
        claimsPerCustomer: 1,
        stockLimit: null,
        notify: false,
        banner: null,
      }}
      nowIso="2026-12-22T12:00:00Z"
      canManage
      dropTakenToday={false}
      locks={OPEN}
      {...(country ? { country } : {})}
    />
  );
  const value = (id: string): string => screen.getByTestId<HTMLInputElement>(id).value;

  it("names the country and fills the shop's own times; a UK form keeps its words and times", () => {
    const { unmount } = render(form("shop", "SA"));
    const validity = screen.getByTestId("offer-validity").textContent;
    expect(validity).toContain("When it runs (Saudi Arabia)");
    expect(validity).not.toContain("UK");
    expect([value("offer-start-time"), value("offer-end-time")]).toEqual(["09:00", "23:59"]);
    unmount();
    render(form("shop"));
    expect(screen.getByTestId("offer-validity").textContent).toContain("When it runs (UK time)");
    expect([value("offer-start-time"), value("offer-end-time")]).toEqual(["06:00", "20:59"]);
  });

  it("a Daily Drop says when it ends on the shop's clock; a UK one still says 23:59 today", () => {
    const { unmount } = render(form("daily_drop", "SA"));
    const said = screen.getByTestId("offer-drop-times").textContent;
    expect(said).toContain("Ends 23 Dec 2026, 03:00.");
    expect(said).toContain("runs until the next 03:00.");
    expect(said).not.toContain("UK");
    unmount();
    render(form("daily_drop", "GB"));
    expect(screen.getByTestId("offer-drop-times").textContent).toBe(
      "Ends 23:59 today. A Daily Drop starts when you publish it and runs until midnight, UK time. You can post one a day.",
    );
  });
});
