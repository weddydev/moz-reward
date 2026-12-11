// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MARKETPLACE_CATEGORIES_DEFAULT } from "@/lib/content-settings";
import { emptyDraft } from "./sell-model";

vi.mock("./actions", () => ({ createListingAction: vi.fn(), editListingAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market/sell",
}));

const { SellForm } = await import("./SellForm");

const form = () => (
  <SellForm categories={MARKETPLACE_CATEGORIES_DEFAULT} initial={emptyDraft()} now={Date.now()} />
);

/**
 * KI-137 (found in P4-02's E2E): the sell form's fields and photo picker are React state, so a photo picked or a field
 * typed before the form hydrates would be lost. The server HTML sits in a disabled `data-hydrating` fieldset.
 */
describe("[P4-02] the sell form waits for hydration", () => {
  it("[P4-02] the server HTML disables the form (photo picker included) and marks it data-hydrating", () => {
    const html = renderToString(form());
    const gate = html.match(/<fieldset[^>]*data-sell-form[^>]*>/)?.[0] ?? "";
    expect(gate).toContain('disabled=""');
    expect(gate).toContain('data-hydrating=""');
    const inside = html.slice(html.indexOf(gate));
    expect(inside).toContain('data-testid="sell-photo-input"');
    expect(inside).toContain('data-testid="sell-title"');
    expect(inside).toContain('data-testid="sell-submit"');
  });

  it("[P4-02] once hydrated the gate lifts", () => {
    const { container } = render(form());
    const gate = container.querySelector("fieldset[data-sell-form]");
    expect(gate?.hasAttribute("disabled")).toBe(false);
    expect(gate?.hasAttribute("data-hydrating")).toBe(false);
  });
});
