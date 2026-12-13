// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveProfileAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/settings",
}));

const { ProfileCard } = await import("./ProfileCard");

const LOADED = {
  name: "Bean & Leaf",
  tradingName: "",
  category: "bakery",
  description: "",
  phone: "",
};
const card = () => <ProfileCard shopId="0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11" initial={LOADED} />;

/**
 * KI-137 (P4-10, CI 49054877373, WebKit + iPhone 14): the profile fields are React state, so text typed before the
 * card hydrates was wiped by hydration and the save sent the old value (an emptied description, or the other tab's
 * rename lost). The server HTML sits in a disabled `data-hydrating` fieldset, and Save waits too.
 */
describe("[P4-10] profile card waits for hydration (KI-137)", () => {
  it("[P4-10] the server HTML disables the fields and Save and marks the fields data-hydrating", () => {
    const html = renderToString(card());
    const gate = html.match(/<fieldset[^>]*data-profile-form[^>]*>/)?.[0] ?? "";
    expect(gate).toContain('disabled=""');
    expect(gate).toContain('data-hydrating=""');
    const inside = html.slice(html.indexOf(gate), html.indexOf("</fieldset>"));
    expect(inside).toContain("Shop name");
    expect(inside).toContain("Description");
    const save = html.match(/<button[^>]*data-testid="settings-profile-save"[^>]*>/)?.[0] ?? "";
    expect(save).toContain('disabled=""');
  });

  it("[P4-10] once hydrated the gate lifts", () => {
    const { container } = render(card());
    const gate = container.querySelector("fieldset[data-profile-form]");
    expect(gate).not.toBeNull();
    expect(gate?.hasAttribute("disabled")).toBe(false);
    expect(gate?.hasAttribute("data-hydrating")).toBe(false);
    expect(
      container.querySelector('[data-testid="settings-profile-save"]')?.hasAttribute("disabled"),
    ).toBe(false);
  });
});
