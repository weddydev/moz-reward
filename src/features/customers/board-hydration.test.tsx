// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberId } from "@/lib/brand";
import type { CustomerRow } from "@/server/repos/customers";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/customers",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./actions", () => ({ customerDirectoryAction: vi.fn() }));

const { CustomersBoard } = await import("./CustomersBoard");

const row: CustomerRow = {
  membershipId: "01a25e09-43c0-714e-a667-11f7c1a0758b",
  memberUserId: "01a25e09-43c0-714e-a667-11f7c1a0758c",
  name: "Aisha Khan",
  memberId: "K7Q42M" as MemberId,
  erased: false,
  joinedAt: new Date("2026-11-01T10:00:00Z"),
  leftAt: null,
  visits: 3,
  lastVisitAt: new Date("2026-12-08T10:00:00Z"),
  progressGold: 40,
  ingotsCompleted: 0,
  tier: "bronze",
  ingotSize: 100,
  marketingOptIn: null,
  totalSpendPence: 1250,
  cursor: { num: "1", id: "01a25e09-43c0-714e-a667-11f7c1a0758b" },
};

const board = (): React.JSX.Element => (
  <CustomersBoard
    shopId="s1"
    segment="all"
    sort="recent"
    counts={{ all: 1, lapsed: 0, close: 0, top: 0, new: 0 }}
    topAsOf={new Date("2026-12-10T02:00:00Z")}
    rows={[row]}
    next={null}
    now={new Date("2026-12-10T10:00:00Z")}
  />
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * KI-321 (P3-14, FOLLOWUPS [P3-14] 10 Dec): the server can't know the width, so it sends the phone cards; a desktop
 * swaps in the table once React runs. A tap on a server card's profile link as the table replaces it is lost (the
 * press starts on the card, the release lands on the table). The card list is inert and marked `data-hydrating`
 * until React owns it, like ShopsBoard's; once hydrated the cards are live.
 */
describe("[P3-14] Customers list: the server's card list waits for React (KI-321)", () => {
  it("[P3-14] the server-rendered card list is inert and marked data-hydrating", () => {
    const html = renderToString(board());
    const list = /<ul[^>]*data-testid="customers-list"[^>]*>/.exec(html)?.[0] ?? "";
    expect(list).not.toBe("");
    expect(list).toContain('inert=""');
    expect(list).toContain('data-hydrating=""');
    expect(html).toContain('href="/dashboard/customers/01a25e09-43c0-714e-a667-11f7c1a0758b"');
  });

  it("[P3-14] once React owns the page, the phone card list is neither inert nor hydrating", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(board());
    const list = screen.getByTestId("customers-list");
    expect(list.tagName).toBe("UL");
    expect(list).not.toHaveAttribute("inert");
    expect(list).not.toHaveAttribute("data-hydrating");
  });
});
