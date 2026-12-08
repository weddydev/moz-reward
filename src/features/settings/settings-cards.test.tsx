// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAP_TILES } from "@/lib/map-tiles";

const actions = vi.hoisted(() => ({
  saveClosuresAction: vi.fn(),
  saveQuickPicksAction: vi.fn(),
  saveHoursAction: vi.fn(),
  saveLocationAction: vi.fn(),
  findPostcodeAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/settings",
}));

const { PinMap } = await import("./PinMap");
const { ClosuresCard } = await import("./ClosuresCard");
const { QuickPicksCard } = await import("./QuickPicksCard");
const { HoursCard } = await import("./HoursCard");
const { LocationCard } = await import("./LocationCard");

const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const CENTRE = { lat: 51.5308, lng: -0.1238 };

class Noop {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  // jsdom has neither; the components only need them to exist.
  vi.stubGlobal("ResizeObserver", Noop);
  Object.assign(Element.prototype, { setPointerCapture: () => undefined });
});
beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const click = async (el: HTMLElement): Promise<void> => {
  await act(async () => {
    fireEvent.click(el);
    await Promise.resolve();
  });
};

describe("[P2-05] PinMap: the map moves under a fixed pin", () => {
  it("[P2-05] arrow keys move the pin the way they point (Shift four times as far); other keys do nothing", () => {
    const onMove = vi.fn();
    render(<PinMap centre={CENTRE} onMove={onMove} label="Your shop's location" />);
    const map = screen.getByRole("application", { name: "Your shop's location" });
    fireEvent.keyDown(map, { key: "ArrowRight" });
    fireEvent.keyDown(map, { key: "ArrowUp" });
    fireEvent.keyDown(map, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(map, { key: "a" });
    expect(onMove).toHaveBeenCalledTimes(3);
    const [east, north, west4] = onMove.mock.calls.map((c) => c[0] as typeof CENTRE);
    expect(east?.lng).toBeGreaterThan(CENTRE.lng);
    expect(east?.lat).toBeCloseTo(CENTRE.lat, 6);
    expect(north?.lat).toBeGreaterThan(CENTRE.lat);
    expect(CENTRE.lng - (west4?.lng ?? 0)).toBeCloseTo(4 * ((east?.lng ?? 0) - CENTRE.lng), 5);
  });

  it("[P2-05] a drag commits once on release; a cancelled drag and a second finger change nothing", () => {
    const onMove = vi.fn();
    render(<PinMap centre={CENTRE} onMove={onMove} label="Map" />);
    const map = screen.getByRole("application", { name: "Map" });
    fireEvent.pointerDown(map, { pointerId: 1, clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.pointerDown(map, { pointerId: 2, clientX: 300, clientY: 300, pointerType: "touch" });
    fireEvent.pointerMove(map, { pointerId: 2, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(map, { pointerId: 1, clientX: 60, clientY: 100 });
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.pointerUp(map, { pointerId: 2 });
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.pointerUp(map, { pointerId: 1 });
    expect(onMove).toHaveBeenCalledTimes(1);
    // Dragging the map left brings what was to the east under the pin.
    expect((onMove.mock.calls[0]?.[0] as typeof CENTRE).lng).toBeGreaterThan(CENTRE.lng);

    fireEvent.pointerDown(map, { pointerId: 3, clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.pointerMove(map, { pointerId: 3, clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(map, { pointerId: 3 });
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it("[P2-16] a locked map (plan paused) neither drags nor takes arrow keys, and drops its drag hint", () => {
    const onMove = vi.fn();
    render(<PinMap centre={CENTRE} onMove={onMove} label="Map" disabled />);
    const map = screen.getByRole("application", { name: "Map" });
    fireEvent.pointerDown(map, { pointerId: 1, clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.pointerMove(map, { pointerId: 1, clientX: 40, clientY: 100 });
    fireEvent.pointerUp(map, { pointerId: 1 });
    fireEvent.keyDown(map, { key: "ArrowRight" });
    expect(onMove).not.toHaveBeenCalled();
    expect(map).toHaveAttribute("aria-disabled", "true");
    expect(map).not.toHaveAttribute("tabindex");
    expect(screen.queryByText(/Drag the map/)).toBeNull();
  });

  it("[P2-05] tiles come only from the OSM origin and the attribution links to OSM's copyright page", () => {
    render(<PinMap centre={CENTRE} onMove={() => undefined} label="Map" />);
    const map = screen.getByRole("application", { name: "Map" });
    const imgs = [...map.querySelectorAll("img")];
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs)
      expect(img.getAttribute("src")).toMatch(/^https:\/\/tile\.openstreetmap\.org\/17\//);
    const link = screen.getByRole("link", { name: MAP_TILES.attribution });
    expect(link).toHaveAttribute("href", MAP_TILES.attributionUrl);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});

describe("[P2-05] Settings cards: client checks before the server", () => {
  it("[P2-05] closures: past and duplicate dates are refused inline; the list stays sorted and saves as is", async () => {
    actions.saveClosuresAction.mockResolvedValue({ ok: true, data: { saved: true } });
    render(
      <ClosuresCard
        shopId={SHOP}
        today="2026-12-01"
        initial={[{ date: "2026-12-25", note: "Christmas" }]}
      />,
    );
    const date = screen.getByLabelText("Date");
    const add = screen.getByTestId("settings-closure-add");
    fireEvent.change(date, { target: { value: "2026-11-30" } });
    await click(add);
    expect(screen.getByText("A closure can't be in the past.")).toBeInTheDocument();
    fireEvent.change(date, { target: { value: "2026-12-25" } });
    await click(add);
    expect(screen.getByText("That day is already in your closures.")).toBeInTheDocument();
    // 28 Mar 2027 is the day the clocks go forward: just another date.
    fireEvent.change(date, { target: { value: "2027-03-28" } });
    await click(add);
    fireEvent.change(date, { target: { value: "2026-12-01" } });
    await click(add);
    const items = within(screen.getByTestId("settings-closure-list")).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining("1 Dec 2026"),
      expect.stringContaining("25 Dec 2026"),
      expect.stringContaining("28 Mar 2027"),
    ]);
    await click(screen.getByTestId("settings-closures-save"));
    expect(actions.saveClosuresAction).toHaveBeenCalledWith({
      shopId: SHOP,
      rows: [
        { date: "2026-12-01", note: null },
        { date: "2026-12-25", note: "Christmas" },
        { date: "2027-03-28", note: null },
      ],
    });
  });

  it("[P2-05] quick picks: a price that isn't an amount blocks the save; good ones go as pence or null", async () => {
    actions.saveQuickPicksAction.mockResolvedValue({ ok: true, data: { saved: true, picks: [] } });
    render(<QuickPicksCard shopId={SHOP} initial={[{ label: "Flat white", pricePence: 340 }]} />);
    expect(screen.getByLabelText("Price (£)")).toHaveValue("3.40");
    await click(screen.getByTestId("settings-quick-pick-add"));
    fireEvent.change(screen.getByLabelText("Item 2"), { target: { value: "Croissant" } });
    fireEvent.change(screen.getAllByLabelText("Price (£)")[1] as HTMLElement, {
      target: { value: "two pounds" },
    });
    await click(screen.getByTestId("settings-quick-picks-save"));
    expect(actions.saveQuickPicksAction).not.toHaveBeenCalled();
    expect(screen.getByText("Enter the amount in pounds, like 12.50.")).toBeInTheDocument();
    fireEvent.change(screen.getAllByLabelText("Price (£)")[1] as HTMLElement, {
      target: { value: "" },
    });
    await click(screen.getByTestId("settings-quick-picks-save"));
    expect(actions.saveQuickPicksAction).toHaveBeenCalledWith({
      shopId: SHOP,
      picks: [
        { label: "Flat white", pricePence: 340 },
        { label: "Croissant", pricePence: null },
      ],
    });
  });

  it("[P3-14] a session that ended mid-save says so in the card with a Sign in link back here (QA Q3)", async () => {
    actions.saveQuickPicksAction.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
    });
    render(<QuickPicksCard shopId={SHOP} initial={[{ label: "Flat white", pricePence: 340 }]} />);
    expect(screen.queryByTestId("settings-sign-in")).toBeNull();
    fireEvent.change(screen.getByLabelText("Item 1"), { target: { value: "Latte" } });
    await click(screen.getByTestId("settings-quick-picks-save"));
    const alert = screen.getByTestId("settings-signed-out");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert.textContent).toBe("Please sign in to continue. Sign in");
    expect(screen.getByTestId("settings-sign-in")).toHaveAttribute(
      "href",
      "/staff/sign-in?returnTo=%2Fdashboard%2Fsettings",
    );
  });

  it("[P2-05] quick picks: the add button stops at 8", async () => {
    render(
      <QuickPicksCard
        shopId={SHOP}
        initial={Array.from({ length: 7 }, (_, i) => ({
          label: `Item ${String(i)}`,
          pricePence: null,
        }))}
      />,
    );
    const add = screen.getByTestId("settings-quick-pick-add");
    expect(add).toBeEnabled();
    await click(add);
    expect(add).toBeDisabled();
  });

  it("[P2-05] hours: an overnight window says next day, Copy Monday fills Tue–Fri, the server's day error shows on that day", async () => {
    actions.saveHoursAction.mockResolvedValue({
      ok: false,
      error: {
        message: "Check the form.",
        fieldErrors: { day3: ["Wednesday: Two opening times overlap."] },
      },
    });
    render(
      <HoursCard
        shopId={SHOP}
        initial={[
          { weekday: 1, opens: "18:00", closes: "02:00" },
          { weekday: 6, opens: "10:00", closes: "16:00" },
        ]}
      />,
    );
    const monday = screen.getByTestId("settings-hours-day-1");
    expect(within(monday).getByText("Next day")).toBeInTheDocument();
    expect(within(monday).getByTestId("settings-hours-summary")).toHaveTextContent(
      "6pm–2am next day",
    );
    expect(
      within(screen.getByTestId("settings-hours-day-7")).getByTestId("settings-hours-summary"),
    ).toHaveTextContent("Closed");
    await click(screen.getByTestId("settings-hours-copy"));
    for (const d of [2, 3, 4, 5]) {
      expect(
        within(screen.getByTestId(`settings-hours-day-${String(d)}`)).getByTestId(
          "settings-hours-summary",
        ),
      ).toHaveTextContent("6pm–2am next day");
    }
    await click(screen.getByTestId("settings-hours-save"));
    const rows = (actions.saveHoursAction.mock.calls[0]?.[0] as { rows: unknown[] }).rows;
    expect(rows).toHaveLength(6);
    expect(rows).toContainEqual({ weekday: 6, opens: "10:00", closes: "16:00" });
    expect(within(screen.getByTestId("settings-hours-day-3")).getByRole("alert")).toHaveTextContent(
      "Wednesday: Two opening times overlap.",
    );
  });

  it("[P2-05] location: Find centres the map on the postcode and the save asks for the postcode's centre (pin null)", async () => {
    actions.findPostcodeAction.mockResolvedValue({
      ok: true,
      data: { kind: "found", postcode: "NW1 7JR", centre: CENTRE },
    });
    actions.saveLocationAction.mockResolvedValue({
      ok: true,
      data: { saved: true, location: CENTRE },
    });
    render(
      <LocationCard
        shopId={SHOP}
        initial={{
          addressLine1: "1 High St",
          addressLine2: "",
          town: "London",
          postcode: "",
          location: null,
        }}
      />,
    );
    expect(screen.getByTestId("settings-pin-empty")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("settings-postcode"), { target: { value: "nw17jr" } });
    await click(screen.getByTestId("settings-postcode-find"));
    expect(screen.getByTestId("settings-postcode")).toHaveValue("NW1 7JR");
    expect(screen.getByTestId("settings-pin-map")).toHaveAttribute("data-lat", String(CENTRE.lat));
    await click(screen.getByTestId("settings-location-save"));
    expect(actions.saveLocationAction).toHaveBeenCalledWith({
      shopId: SHOP,
      addressLine1: "1 High St",
      addressLine2: "",
      town: "London",
      postcode: "NW1 7JR",
      pin: null,
    });
  });

  it("[P2-05] location: postcodes.io down keeps the saved pin movable and says so; the moved pin is what saves", async () => {
    actions.findPostcodeAction.mockResolvedValue({ ok: true, data: { kind: "unavailable" } });
    actions.saveLocationAction.mockResolvedValue({
      ok: true,
      data: { saved: true, location: CENTRE },
    });
    render(
      <LocationCard
        shopId={SHOP}
        initial={{
          addressLine1: "1 High St",
          addressLine2: "",
          town: "",
          postcode: "NW1 7JR",
          location: CENTRE,
        }}
      />,
    );
    await click(screen.getByTestId("settings-postcode-find"));
    expect(screen.getByTestId("settings-postcode-note")).toHaveTextContent(
      "We can't look up postcodes right now. You can still move the pin on the map.",
    );
    fireEvent.keyDown(screen.getByTestId("settings-pin-map"), { key: "ArrowDown" });
    await click(screen.getByTestId("settings-location-save"));
    const pin = (actions.saveLocationAction.mock.calls[0]?.[0] as { pin: typeof CENTRE }).pin;
    expect(pin.lat).toBeLessThan(CENTRE.lat);
  });

  it("[P2-05] location: postcodes.io down on first set-up (no pin, no map) asks for a retry, never points at a map", async () => {
    actions.findPostcodeAction.mockResolvedValue({ ok: true, data: { kind: "unavailable" } });
    render(
      <LocationCard
        shopId={SHOP}
        initial={{
          addressLine1: "",
          addressLine2: "",
          town: "",
          postcode: "NW1 7JR",
          location: null,
        }}
      />,
    );
    await click(screen.getByTestId("settings-postcode-find"));
    expect(screen.getByTestId("settings-postcode-note")).toHaveTextContent(
      "We can't look up postcodes right now. Try again in a few minutes.",
    );
    expect(screen.queryByTestId("settings-pin-map")).toBeNull();
    actions.findPostcodeAction.mockResolvedValue({ ok: true, data: { kind: "not_found" } });
    await click(screen.getByTestId("settings-postcode-find"));
    expect(screen.getByTestId("settings-postcode-note")).toHaveTextContent(
      "We couldn't find that postcode. Check it and try again.",
    );
  });
});
