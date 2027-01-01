// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ saveSocialLinksAction: save }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/settings",
}));

const { SocialCard } = await import("./SocialCard");

const WEBSITE = "https://not-the-cafe.example/";
const INSTAGRAM = "https://www.instagram.com/bean.leaf";
const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const initial = { instagram: "", facebook: "", tiktok: "", whatsapp: "", x: "", website: WEBSITE };
const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const press = async (times: number) => {
  fireEvent.click(screen.getByTestId("settings-social-save"));
  await waitFor(() => {
    expect(save).toHaveBeenCalledTimes(times);
  });
  await waitFor(() => {
    expect(screen.getByTestId("settings-social-save")).not.toHaveAttribute("aria-busy", "true");
  });
};
const sent = () => (save.mock.lastCall as [{ links: object }])[0].links;

beforeEach(() => {
  save.mockReset();
});

describe("[P5-14] the social links card sends what the owner changed", () => {
  it("[P5-14] a link an admin took off since the page opened isn't sent back, and goes from its box", async () => {
    save.mockResolvedValue({ ok: true, data: { saved: true, links: { instagram: INSTAGRAM } } });
    render(<SocialCard shopId={SHOP} initial={initial} />);
    type("Instagram", "@bean.leaf");
    await press(1);
    expect(save).toHaveBeenCalledWith({ shopId: SHOP, links: { instagram: "@bean.leaf" } });
    await waitFor(() => {
      expect(screen.getByLabelText("Website")).toHaveValue("");
    });
    expect(screen.getByLabelText("Instagram")).toHaveValue("@bean.leaf");
    // Saved is the new base: nothing more to send, and the link typed again is a change.
    await press(2);
    expect(sent()).toEqual({});
    type("Website", WEBSITE);
    await press(3);
    expect(sent()).toEqual({ website: WEBSITE });
  });

  it("[P5-14] after a refusal the same changes are sent again", async () => {
    save.mockResolvedValue({ ok: false, error: { message: "No.", fieldErrors: { x: ["No."] } } });
    render(<SocialCard shopId={SHOP} initial={initial} />);
    type("Website", "");
    await press(1);
    await press(2);
    expect(sent()).toEqual({ website: "" });
    expect(screen.getByLabelText("Website")).toHaveValue("");
  });
});
