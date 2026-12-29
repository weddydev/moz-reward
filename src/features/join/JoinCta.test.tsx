// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JoinCta } from "./JoinCta";

const page = vi.hoisted(() => ({ hydrated: false }));
vi.mock("@/lib/use-hydrated", () => ({ useHydrated: () => page.hydrated }));
vi.mock("./JoinSheet", () => ({
  JoinSheet: ({ open }: { open: boolean }) => (open ? <p>The join sheet</p> : null),
}));

describe("[P5-09] Collect points", () => {
  it("a tap in the render before the page counts as hydrated still opens the sheet", async () => {
    const cta = (
      <JoinCta
        autoOpen={false}
        shopCode="ABC123"
        shopName="Brew & Bloom"
        asks={{ needsProfile: false, termsVersion: null, age: "none", refusal: null }}
        today={{ year: 2026, month: 12 }}
        consent={{ version: 1 } as never}
      />
    );
    const { rerender } = render(<div key="a">{cta}</div>);
    fireEvent.click(screen.getByTestId("landing-collect"));
    page.hydrated = true;
    rerender(<div key="a">{<JoinCta {...cta.props} />}</div>);
    expect(await screen.findByText("The join sheet")).toBeTruthy();
  });
});
