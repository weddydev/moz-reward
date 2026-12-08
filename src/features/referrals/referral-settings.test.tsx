// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ inviteCodeAction: vi.fn(), saveReferralSettingsAction: save }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/loyalty",
}));

const SHOP = "0193d1c4-0000-7000-8000-000000000000";

async function renderSettings(bonusGold: number | null): Promise<void> {
  const { ReferralSettings } = await import("./ReferralSettings");
  render(<ReferralSettings shopId={SHOP} bonusGold={bonusGold} />);
}

beforeEach(() => {
  save.mockReset();
});
afterEach(() => {
  cleanup();
});

describe("[P3-14] referral settings (P3-D close follow-ups)", () => {
  it("[P3-14] the hint writes the range as 1–1,000", async () => {
    await renderSettings(50);
    expect(screen.getByText("1–1,000. Applies from the next approval.")).toBeTruthy();
  });

  it("[P3-14] a save sends the value the page was opened on, so a second tab can't silently win (QA Q4)", async () => {
    save.mockResolvedValue({ ok: true, data: { bonusGold: 80 } });
    await renderSettings(50);
    fireEvent.change(screen.getByTestId("referral-bonus"), { target: { value: "80" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("referral-save"));
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledWith({ shopId: SHOP, bonusGold: 80, baseBonusGold: 50 });
  });

  it("[P3-14] an ended session says so with a Sign in link back to this page (QA Q3)", async () => {
    save.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
    });
    await renderSettings(null);
    fireEvent.click(screen.getByRole("switch"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("referral-save"));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert").textContent).toBe("Please sign in to continue. Sign in");
    expect(screen.getByTestId("referral-sign-in").getAttribute("href")).toBe(
      "/staff/sign-in?returnTo=%2Fdashboard%2Floyalty",
    );
  });
});
