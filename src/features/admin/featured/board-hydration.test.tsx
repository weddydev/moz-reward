// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SlotRowView } from "./rows";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/featured",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("./actions", () => ({
  cancelFeaturedSlotAction: vi.fn(),
  createFeaturedSlotAction: vi.fn(),
  editFeaturedSlotAction: vi.fn(),
  recordFeaturedPaymentAction: vi.fn(),
}));

const { FeaturedBoard } = await import("./FeaturedBoard");

const slot = (id: string, phase: SlotRowView["phase"]): SlotRowView => ({
  id,
  shop: "Brew & Bloom",
  code: "BRW-001",
  country: null,
  currency: "GBP",
  startsAt: "2026-12-07T09:00:00.000Z",
  endsAt: "2026-12-13T10:00:00.000Z",
  when: "7 Dec 2026, 09:00 to 13 Dec 2026, 10:00",
  phase,
  phaseLabel: phase === "running" ? "Running" : "Ended",
  tone: phase === "running" ? "open" : "closed",
  payment: null,
  canMove: phase === "running",
  canCancel: phase === "running",
  canPay: true,
});

/**
 * KI-321 sweep (P3-14, FOLLOWUPS [P3-14]): the server can't know the width, so it sends the phone cards; a desktop
 * swaps in the table once React runs. "Move", "Record payment" or "Cancel" tapped on the server's card before then
 * has no handler and is lost. Every card list is inert and marked `data-hydrating` until React owns it.
 */
describe("[P3-14] Featured slots: the server's card lists wait for React (KI-321)", () => {
  it("[P3-14] the current and ended card lists are inert and marked data-hydrating", () => {
    const html = renderToString(
      <FeaturedBoard
        current={[slot("s1", "running")]}
        ended={[slot("s2", "ended")]}
        taken={[{ country: "GB", taken: 1 }]}
        today="2026-12-09"
      />,
    );
    const lists = html.match(/<ul[^>]*>/g) ?? [];
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      expect(list).toContain('inert=""');
      expect(list).toContain('data-hydrating=""');
    }
  });
});

describe("[IC-2] Featured slots: places per country", () => {
  it("[IC-2] each country has its own count of 3, and a row outside the UK names its country", () => {
    const html = (taken: React.ComponentProps<typeof FeaturedBoard>["taken"]) =>
      renderToString(
        <FeaturedBoard
          current={[{ ...slot("s1", "running"), country: "Saudi Arabia" }]}
          ended={[]}
          taken={taken}
          today="2026-12-09"
        />,
      ).replaceAll("<!-- -->", "");
    const both = html([
      { country: "GB", taken: 3 },
      { country: "SA", taken: 1 },
    ]);
    expect(both).toContain("United Kingdom: 3 of 3 places taken now");
    expect(both).toContain("Saudi Arabia: 1 of 3 places taken now");
    expect(both).toContain("BRW-001</span> · Saudi Arabia");
    expect(html([{ country: "GB", taken: 1 }])).toContain(">1 of 3 places taken now<");
  });
});
