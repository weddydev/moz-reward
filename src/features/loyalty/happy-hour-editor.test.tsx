// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CountryCode } from "@/lib/countries";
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

/** Winter: Riyadh is 3 hours ahead of London, Kolkata 5½. */
const WINTER = "2026-12-29T12:00:00.000Z";

async function renderEditor(
  happyHours: HappyHours,
  country?: CountryCode,
  serverNow = WINTER,
): Promise<{ container: HTMLElement; unmount: () => void }> {
  const { HappyHourEditor } = await import("./HappyHourEditor");
  return render(
    <HappyHourEditor
      shopId={SHOP}
      version={3}
      happyHours={happyHours}
      serverNow={serverNow}
      {...(country ? { country } : {})}
    />,
  );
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

const friday = (start: string, end: string, more: Partial<HappyHours> = {}): HappyHours => ({
  paused: false,
  notify: false,
  windows: [{ day: 5, start, end, percent: 200 }],
  ...more,
});
/** The rows as the owner reads them: day, start, end. */
const rows = (): string[][] =>
  screen
    .getAllByTestId("happy-hour-window")
    .map((row) =>
      [...row.querySelectorAll<HTMLInputElement>("select, input[type=time]")].map((f) => f.value),
    );
const MOVED = "These hours are now in your shop's own time. Check them and save.";

async function saveNow(): Promise<unknown> {
  save.mockResolvedValue({ ok: true, data: { kind: "saved" } });
  await act(async () => {
    fireEvent.click(screen.getByTestId("happy-hour-save"));
    await Promise.resolve();
  });
  return (save.mock.calls[0]?.[0] as { happyHours: unknown } | undefined)?.happyHours;
}

describe("[IC-3] happy hour editor on the shop's own clock", () => {
  it("[IC-3] a UK shop reads UK time, opens unchanged and saves without a clock", async () => {
    const { container } = await renderEditor(friday("15:00", "17:00"));
    expect(screen.getByText(/UK time; a window starts/)).toBeTruthy();
    expect(container.textContent).not.toContain("own time");
    expect(rows()).toEqual([["5", "15:00", "17:00"]]);
    expect(screen.getByTestId("happy-hour-save")).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: /Pause happy hours/ }));
    expect(await saveNow()).toStrictEqual(friday("15:00", "17:00", { paused: true }));
  });

  it("[IC-3] hours already on the shop's clock open as saved, named by the country, and keep the clock", async () => {
    const { container } = await renderEditor(friday("15:00", "17:00", { clock: "SA" }), "SA");
    expect(screen.getByText(/Saudi Arabia time; a window starts/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/\bUK\b|London/);
    expect(screen.queryByText(MOVED)).toBeNull();
    expect(rows()).toEqual([["5", "15:00", "17:00"]]);
    expect(screen.getByTestId("happy-hour-save")).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: /Pause happy hours/ }));
    expect(await saveNow()).toStrictEqual(friday("15:00", "17:00", { paused: true, clock: "SA" }));
  });

  it("[IC-3] London hours open in the shop's time with the line to check them, and can be saved as they are", async () => {
    await renderEditor(friday("15:00", "17:00"), "SA");
    expect(screen.getByText(MOVED)).toBeTruthy();
    expect(rows()).toEqual([["5", "18:00", "20:00"]]);
    // Nothing was edited, so there is nothing to discard.
    expect(screen.queryByRole("button", { name: "Discard changes" })).toBeNull();
    expect(await saveNow()).toStrictEqual(friday("18:00", "20:00", { clock: "SA" }));
  });

  it("[IC-3] the change follows the server's date: London summer time is an hour less", async () => {
    await renderEditor(friday("15:00", "17:00"), "IN", "2027-07-01T12:00:00.000Z");
    expect(rows()).toEqual([["5", "19:30", "21:30"]]);
  });

  it("[IC-3] paused hours keep their times, and the line says which clock they are read on from now", async () => {
    await renderEditor(friday("15:00", "17:00", { paused: true }), "PK");
    const line = "Check these times: they are read in Pakistan time from now on.";
    expect(screen.getByTestId("happy-hour-moved").textContent).toBe(line);
    expect(rows()).toEqual([["5", "15:00", "17:00"]]);
    fireEvent.click(screen.getByRole("switch", { name: /Pause happy hours/ }));
    // The rows were not changed on opening, whatever the switch says now.
    expect(screen.getByTestId("happy-hour-moved").textContent).toBe(line);
    expect(await saveNow()).toStrictEqual(friday("15:00", "17:00", { clock: "PK" }));
  });

  it("[IC-3] a first window at a shop without hours needs no check and is saved with the clock", async () => {
    await renderEditor({ paused: false, notify: false, windows: [] }, "PK");
    expect(screen.queryByText(MOVED)).toBeNull();
    expect(screen.getByTestId("happy-hour-save")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add a window" }));
    expect(await saveNow()).toStrictEqual({
      paused: false,
      notify: false,
      windows: [{ day: 1, start: "15:00", end: "17:00", percent: 200 }],
      clock: "PK",
    });
  });

  it("[IC-3] a split at midnight that passes 3 a day says why it can't save, until a window goes (L5)", async () => {
    const at = (day: 5 | 6, start: string, end: string) =>
      ({ day, start, end, percent: 200 }) as const;
    const windows = [
      at(5, "20:00", "23:00"), // Fri 23:00–23:59 and Sat 00:00–02:00 in Riyadh
      at(6, "08:00", "09:00"),
      at(6, "10:00", "11:00"),
      at(6, "12:00", "13:00"),
    ];
    await renderEditor({ paused: false, notify: false, windows }, "SA");
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole("alert").textContent).toMatch(/split in two at midnight.*3 windows/);
    expect(screen.getByTestId("happy-hour-save")).toBeDisabled();
    const last = screen.getAllByRole("button", { name: "Remove the Saturday window" }).at(-1);
    if (last) fireEvent.click(last);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("happy-hour-save")).not.toBeDisabled();
  });
});
