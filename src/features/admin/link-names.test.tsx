// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/admin",
}));
vi.mock("@/features/admin/qr-nfc/actions", () => ({
  markTagBatchAction: vi.fn(),
  regenerateTagBatchAction: vi.fn(),
  tagBatchStatusAction: vi.fn(),
}));

const { OverviewFraud } = await import("./overview/OverviewFraud");
const { BatchesList } = await import("./qr-nfc/BatchesList");

/** WCAG 2.5.3: someone who says the words on a link opens it, so its name holds them in the order shown. */
describe("[P5-14] admin links are named with the words they show", () => {
  it("[P5-14] a severity's open fraud flags", () => {
    const row = {
      key: "high",
      label: "High",
      value: "3",
      href: "/admin/fraud?severity=high",
    } as const;
    render(<OverviewFraud fraud={{ total: "3", href: "/admin/fraud", rows: [row] }} />);
    const list = screen.getByRole("list", { name: "Open fraud flags by severity" });
    expect(within(list).getByRole("link")).toHaveAccessibleName("High 3 open flags");
  });

  it("[P5-14] a batch's sheet", () => {
    render(
      <BatchesList
        batches={[
          {
            id: "b-1",
            ready: true,
            created: "3 Dec 2026, 14:05",
            createdBy: "Sam",
            tags: 2,
            shops: [{ id: "s-1", code: "BREW1", name: "Brew & Bloom Café" }],
            progress: "2 generated",
            canShip: false,
            canActivate: false,
            failed: false,
            canRegenerate: false,
          },
        ]}
      />,
    );
    const sheet = screen.getByTestId("batch-sheet");
    expect(sheet).toHaveAccessibleName("Sheet (PDF) for 2 tags");
    expect(sheet).toHaveTextContent("Sheet (PDF)");
  });
});
