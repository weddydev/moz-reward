// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BoardRow } from "./view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/requests",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("./actions", () => ({
  approveRequestAction: vi.fn(),
  ownerApproveAction: vi.fn(),
  rejectRequestAction: vi.fn(),
}));

const { RequestsBoard } = await import("./RequestsBoard");

const row: BoardRow = {
  id: "r1",
  status: "pending",
  name: "Ria Shah",
  memberId: "K7Q-42M",
  requestedAt: "14:05",
  requestedIso: "2026-12-09T14:05:00.000Z",
  visits: "First visit",
  lastVisit: null,
  amountRequired: false,
  proposal: null,
  canDecide: true,
  waiting: null,
  source: "request",
  streak: { weeks: 0, lastWeekStart: null },
  outcome: null,
};

/**
 * KI-321 again (P3-14, FOLLOWUPS [P3-11] referrals.spec flake, CI 48125654322 desktop1440): the server can't know the
 * width, so it sends the phone cards; a desktop swaps in the table once React runs. "Approve" tapped on the server's
 * card before then had no handler: the approve panel never opened (staff would lose that tap too). The card list is
 * inert and marked `data-hydrating` until React owns it, so an early tap waits and lands on the live layout.
 */
describe("[P3-14] Requests board: the server's card list waits for React (KI-321)", () => {
  it("[P3-14] the server-rendered card list is inert and marked data-hydrating", () => {
    const html = renderToString(
      <RequestsBoard
        shopId="s1"
        tab="pending"
        counts={{ pending: 1, awaiting: 0, approved: 0 }}
        rows={[row]}
        older={null}
        paged={false}
        preview={{ versions: [], quickPicks: [], cap: { pence: 0, gold: 0 }, limit: null }}
      />,
    );
    const list = html.match(/<ul[^>]*data-testid="requests-list"[^>]*>/)?.[0] ?? "";
    expect(list).not.toBe("");
    expect(list).toContain('inert=""');
    expect(list).toContain('data-hydrating=""');
  });
});
