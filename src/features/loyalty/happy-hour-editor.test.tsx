// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HappyHours, WEEKDAYS } from "@/lib/loyalty/happy-hour";

const save = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ saveHappyHoursAction: save }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/loyalty",
}));

const SHOP = "0193d1c4-0000-7000-8000-000000000000";
const everyDay: HappyHours = {
  paused: false,
  notify: false,
  windows: WEEKDAYS.map((day) => ({ day, start: "15:00", end: "17:00", percent: 200 })),
};

async function renderEditor(happyHours: HappyHours): Promise<void> {
  const { HappyHourEditor } = await import("./HappyHourEditor");
  render(<HappyHourEditor shopId={SHOP} version={3} happyHours={happyHours} />);
}

beforeEach(() => {
  save.mockReset();
});
afterEach(() => {
  cleanup();
});

describe("[P3-14] happy hour editor (P3-D close follow-ups)", () => {
  it("[P3-14] Add a window with a window on every weekday adds a row that is valid as added (QA Q11)", async () => {
    await renderEditor(everyDay);
    fireEvent.click(screen.getByRole("button", { name: "Add a window" }));
    expect(screen.getAllByTestId("happy-hour-window")).toHaveLength(8);
    expect(screen.queryByText(/overlaps/i)).toBeNull();
    expect(screen.getByTestId("happy-hour-save")).not.toBeDisabled();
  });

  it("[P3-14] an ended session says so with a Sign in link back to this page (QA Q3)", async () => {
    save.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
    });
    await renderEditor(everyDay);
    fireEvent.click(screen.getByRole("switch", { name: /Pause happy hours/ }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("happy-hour-save"));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert").textContent).toBe("Please sign in to continue. Sign in");
    expect(screen.getByTestId("happy-hour-sign-in").getAttribute("href")).toBe(
      "/staff/sign-in?returnTo=%2Fdashboard%2Floyalty",
    );
  });
});

describe("[DI-03] happy hour editor at a shop outside the UK", () => {
  it("[DI-03] names the windows' clock as London time, never 'UK'; a UK shop keeps UK time", async () => {
    const { HappyHourEditor } = await import("./HappyHourEditor");
    const { container, unmount } = render(
      <HappyHourEditor shopId={SHOP} version={3} happyHours={everyDay} country="SA" />,
    );
    expect(container.textContent).toContain("London time");
    expect(container.textContent).not.toMatch(/\bUK\b/);
    unmount();
    await renderEditor(everyDay);
    expect(screen.getByText(/UK time; a window starts/)).toBeTruthy();
  });
});
