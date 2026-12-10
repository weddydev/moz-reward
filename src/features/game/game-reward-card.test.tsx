// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ saveGameRewardSettingsAction: save }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => "/dashboard/loyalty",
}));

const SHOP = "0193d1c4-0000-7000-8000-000000000000";
const bounds = { thresholdMin: 5, thresholdMax: 200, bonusMaxGold: 50 };

async function renderCard(
  settings: { enabled: boolean; threshold: number; bonusGold: number } = {
    enabled: false,
    threshold: 20,
    bonusGold: 10,
  },
  planLock: string | null = null,
): Promise<void> {
  const { GameRewardCard } = await import("./GameRewardCard");
  render(<GameRewardCard shopId={SHOP} settings={{ ...settings, bounds }} planLock={planLock} />);
}

async function clickSave(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId("game-reward-save"));
    await Promise.resolve();
  });
}

beforeEach(() => {
  save.mockReset();
  refresh.mockReset();
});
afterEach(() => {
  cleanup();
});

describe("[P4-07] the owner's Stack the Gold rewards card (Loyalty page)", () => {
  it("[P4-07] off by default: switch off, no fields, nothing to save", async () => {
    await renderCard();
    expect(screen.getByRole("heading", { name: "Stack the Gold rewards" })).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("game-reward-threshold")).toBeNull();
    expect(screen.getByTestId("game-reward-save").hasAttribute("disabled")).toBe(true);
  });

  it("[P4-07] switching on shows the suggested 20 and 10 with the platform's bounds, and saves them", async () => {
    save.mockResolvedValue({ ok: true, data: { enabled: true, threshold: 20, bonusGold: 10 } });
    await renderCard();
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByTestId<HTMLInputElement>("game-reward-threshold").value).toBe("20");
    expect(screen.getByTestId<HTMLInputElement>("game-reward-bonus").value).toBe("10");
    expect(screen.getByText("5–200. The score a member must reach in one game.")).toBeTruthy();
    expect(screen.getByText("1–50 gold. Paid at most once a day to each member.")).toBeTruthy();
    await clickSave();
    expect(save).toHaveBeenCalledWith({
      shopId: SHOP,
      enabled: true,
      threshold: 20,
      bonusGold: 10,
    });
    expect(refresh).toHaveBeenCalled();
  });

  it("[P4-07] a threshold outside 5–200 or a bonus over 50 is refused on the page, nothing sent", async () => {
    await renderCard({ enabled: true, threshold: 20, bonusGold: 10 });
    fireEvent.change(screen.getByTestId("game-reward-threshold"), { target: { value: "201" } });
    fireEvent.change(screen.getByTestId("game-reward-bonus"), { target: { value: "51" } });
    await clickSave();
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText("Choose a score from 5 to 200.")).toBeTruthy();
    expect(screen.getByText("Choose a bonus from 1 to 50 gold.")).toBeTruthy();
  });

  it("[P4-07] the boundary values 5 / 200 and 50 save", async () => {
    save.mockResolvedValue({ ok: true, data: { enabled: true, threshold: 5, bonusGold: 50 } });
    await renderCard({ enabled: true, threshold: 20, bonusGold: 10 });
    fireEvent.change(screen.getByTestId("game-reward-threshold"), { target: { value: "5" } });
    fireEvent.change(screen.getByTestId("game-reward-bonus"), { target: { value: "50" } });
    await clickSave();
    expect(save).toHaveBeenLastCalledWith({
      shopId: SHOP,
      enabled: true,
      threshold: 5,
      bonusGold: 50,
    });
    fireEvent.change(screen.getByTestId("game-reward-threshold"), { target: { value: "200" } });
    await clickSave();
    expect(save).toHaveBeenLastCalledWith({
      shopId: SHOP,
      enabled: true,
      threshold: 200,
      bonusGold: 50,
    });
  });

  it("[P4-07] the server's field message shows by its field; a refusal shows as an alert", async () => {
    save.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "VALIDATION",
        message: "Check the form.",
        fieldErrors: { bonusGold: ["The bonus can be at most 40 gold."] },
      },
    });
    await renderCard({ enabled: true, threshold: 20, bonusGold: 10 });
    fireEvent.change(screen.getByTestId("game-reward-bonus"), { target: { value: "45" } });
    await clickSave();
    expect(screen.getByText("The bonus can be at most 40 gold.")).toBeTruthy();
    save.mockResolvedValueOnce({
      ok: false,
      error: { code: "FORBIDDEN", message: "You don't have access to that." },
    });
    fireEvent.change(screen.getByTestId("game-reward-bonus"), { target: { value: "30" } });
    await clickSave();
    expect(screen.getByRole("alert").textContent).toBe("You don't have access to that.");
  });

  it("[P4-07] switching off sends the saved values with rewards off", async () => {
    save.mockResolvedValue({ ok: true, data: { enabled: false, threshold: 30, bonusGold: 15 } });
    await renderCard({ enabled: true, threshold: 30, bonusGold: 15 });
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.queryByTestId("game-reward-threshold")).toBeNull();
    await clickSave();
    expect(save).toHaveBeenCalledWith({
      shopId: SHOP,
      enabled: false,
      threshold: 30,
      bonusGold: 15,
    });
  });

  it("[P4-07] while the plan pauses changes, every control is disabled", async () => {
    await renderCard({ enabled: true, threshold: 30, bonusGold: 15 }, "Your plan is restricted.");
    expect(
      screen.getByTestId("game-reward-settings").querySelector("fieldset[data-plan-locked]"),
    ).toBeTruthy();
    expect(screen.getByTestId("game-reward-threshold").matches(":disabled")).toBe(true);
    expect(screen.getByRole("switch").matches(":disabled")).toBe(true);
  });
});
