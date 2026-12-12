// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveSocialLinksAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/settings",
}));

const { SocialCard } = await import("./SocialCard");

const EMPTY = { instagram: "", facebook: "", tiktok: "", whatsapp: "", x: "", website: "" };
const card = () => <SocialCard shopId="0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11" initial={EMPTY} />;

/**
 * KI-137 (CI 49018024573, WebKit): the social link fields are React state, so a link typed before the card hydrates
 * was wiped by hydration and never saved. The server HTML sits in a disabled `data-hydrating` fieldset.
 */
describe("[P2-05] social links card waits for hydration (fix-qa-1212)", () => {
  it("[P2-05] the server HTML disables the fields and Save and marks the fields data-hydrating", () => {
    const html = renderToString(card());
    const gate = html.match(/<fieldset[^>]*data-social-form[^>]*>/)?.[0] ?? "";
    expect(gate).toContain('disabled=""');
    expect(gate).toContain('data-hydrating=""');
    const inside = html.slice(html.indexOf(gate), html.indexOf("</fieldset>"));
    expect(inside).toContain('name="instagram"');
    expect(inside).toContain('name="website"');
    // Save sits in the card's footer, outside the fieldset: disabled on its own until hydrated.
    const save = html.match(/<button[^>]*data-testid="settings-social-save"[^>]*>/)?.[0] ?? "";
    expect(save).toContain('disabled=""');
  });

  it("[P2-05] once hydrated the gate lifts", () => {
    const { container } = render(card());
    const gate = container.querySelector("fieldset[data-social-form]");
    expect(gate).not.toBeNull();
    expect(gate?.hasAttribute("disabled")).toBe(false);
    expect(gate?.hasAttribute("data-hydrating")).toBe(false);
    expect(
      container.querySelector('[data-testid="settings-social-save"]')?.hasAttribute("disabled"),
    ).toBe(false);
  });
});
