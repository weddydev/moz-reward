// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ requestPointsAction: action }));
vi.mock("@/components/ui/Toast", () => ({ toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const SHOP = "shop-1";
const ok = { ok: true, data: { outcome: "created" } };

type Geo = { getCurrentPosition: ReturnType<typeof vi.fn> };
let geo: Geo;

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
};

async function renderPoints() {
  const { RequestPoints } = await import("./RequestPoints");
  render(<RequestPoints shopId={SHOP} shopName="Brew & Bloom" open={null} userId="user-1" />);
}

beforeEach(() => {
  action.mockReset();
  action.mockResolvedValue(ok);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  geo = { getCurrentPosition: vi.fn() };
  Object.defineProperty(navigator, "geolocation", { value: geo, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("[P4-08] request points: the location is added only by a tap (H2, design check M5)", () => {
  it("[P4-08] the visible line is there; a request without a tap sends no position and never asks the browser", async () => {
    const { LOCATION_LINE } = await import("./RequestLocation");
    await renderPoints();
    expect(screen.getByText(LOCATION_LINE)).toBeTruthy();
    fireEvent.click(screen.getByTestId("request-points"));
    await settle();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]?.[0]).not.toHaveProperty("position");
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
  });

  it("[P4-08] a tap with permission given sends the position with the next request only", async () => {
    geo.getCurrentPosition.mockImplementation((ok: (p: unknown) => void) => {
      ok({ coords: { latitude: 53.48, longitude: -2.24, accuracy: 25 } });
    });
    const { LOCATION_ADDED } = await import("./RequestLocation");
    await renderPoints();
    fireEvent.click(screen.getByTestId("request-location-add"));
    await settle();
    expect(screen.getByText(LOCATION_ADDED)).toBeTruthy();
    fireEvent.click(screen.getByTestId("request-points"));
    await settle();
    expect(action.mock.calls[0]?.[0]).toMatchObject({
      position: { lat: 53.48, lng: -2.24, accuracy: 25 },
    });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("[P4-08] permission denied: the request still goes, without a position", async () => {
    geo.getCurrentPosition.mockImplementation((_ok: unknown, fail: (e: unknown) => void) => {
      fail({ code: 1, message: "denied" });
    });
    const { LOCATION_UNAVAILABLE } = await import("./RequestLocation");
    await renderPoints();
    fireEvent.click(screen.getByTestId("request-location-add"));
    await settle();
    expect(screen.getByText(LOCATION_UNAVAILABLE)).toBeTruthy();
    fireEvent.click(screen.getByTestId("request-points"));
    await settle();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]?.[0]).not.toHaveProperty("position");
  });

  it("[P4-08] askPosition: no geolocation, a thrown error or an out-of-range value is no position", async () => {
    const { askPosition } = await import("./RequestLocation");
    expect(await askPosition(null)).toBeNull();
    const throwing = {
      getCurrentPosition: () => {
        throw new Error("blocked");
      },
    } as unknown as Geolocation;
    expect(await askPosition(throwing)).toBeNull();
    const bad = {
      getCurrentPosition: (ok: (p: unknown) => void) => {
        ok({ coords: { latitude: 91, longitude: 0, accuracy: 5 } });
      },
    } as unknown as Geolocation;
    expect(await askPosition(bad)).toBeNull();
  });
});
