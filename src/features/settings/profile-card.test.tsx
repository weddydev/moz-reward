// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ saveProfileAction: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => actions);
vi.mock("@/components/ui/Toast", () => ({ toast }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/settings",
}));

const { ProfileCard } = await import("./ProfileCard");

const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const loaded = {
  name: "Bean & Leaf",
  tradingName: "",
  category: "bakery",
  description: "Fresh bread daily.",
  phone: "+442079460018",
};
const CHANGED =
  "Your profile was changed somewhere else (another tab or device). Reload the page to see it, then save again.";

async function clickSave(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId("settings-profile-save"));
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  actions.saveProfileAction.mockReset();
  toast.mockReset();
});

describe("[P4-10] ProfileCard: a stale tab's save (FOLLOWUPS L130)", () => {
  it("[P4-10] sends the profile it was loaded with; each save's answer is the next save's base", async () => {
    const renamed = { ...loaded, name: "Bean & Leaf Two" };
    actions.saveProfileAction.mockResolvedValue({
      ok: true,
      data: { saved: true, profile: renamed },
    });
    render(<ProfileCard shopId={SHOP} initial={loaded} />);
    fireEvent.change(screen.getByLabelText(/Shop name/), {
      target: { value: "  Bean & Leaf Two " },
    });
    await clickSave();
    expect(actions.saveProfileAction).toHaveBeenLastCalledWith({
      shopId: SHOP,
      ...loaded,
      name: "  Bean & Leaf Two ",
      expected: loaded,
    });
    // The form shows what was stored (trimmed), and the next save is based on it.
    expect(screen.getByLabelText<HTMLInputElement>(/Shop name/).value).toBe("Bean & Leaf Two");
    await clickSave();
    expect(actions.saveProfileAction).toHaveBeenLastCalledWith({
      shopId: SHOP,
      ...renamed,
      expected: renamed,
    });
  });

  it("[P4-10] a refusal (changed elsewhere) says reload, keeps what was typed and the old base", async () => {
    actions.saveProfileAction.mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", message: CHANGED },
    });
    render(<ProfileCard shopId={SHOP} initial={loaded} />);
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: "Now with soup." } });
    await clickSave();
    expect(toast).toHaveBeenCalledWith(CHANGED, "error");
    expect(screen.getByLabelText<HTMLTextAreaElement>(/Description/).value).toBe("Now with soup.");
    await clickSave();
    expect(actions.saveProfileAction).toHaveBeenLastCalledWith({
      shopId: SHOP,
      ...loaded,
      description: "Now with soup.",
      expected: loaded,
    });
  });
});
