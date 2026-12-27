// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dashboard/settings",
}));

const { SettingsCard } = await import("./SettingsCard");

const card = () => (
  <SettingsCard title="Hours" testId="card" footer={<button type="button">Save</button>}>
    <input name="open" />
  </SettingsCard>
);

/** KI-137, for every Settings card: text typed before hydration was wiped, so nothing can be typed or saved before it. */
describe("[P5-14] settings cards wait for hydration", () => {
  it("[P5-14] the server HTML disables the fields and the buttons", () => {
    const html = renderToString(card());
    const gates = html.match(/<fieldset[^>]*>/g) ?? [];
    expect(gates).toHaveLength(2);
    for (const gate of gates) {
      expect(gate).toContain('disabled=""');
      expect(gate).toContain('data-hydrating=""');
    }
  });

  it("[P5-14] once hydrated the gates lift", () => {
    const { container } = render(card());
    expect(container.querySelectorAll("fieldset")).toHaveLength(2);
    expect(container.querySelector("fieldset[disabled], [data-hydrating]")).toBeNull();
  });
});
