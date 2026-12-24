// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StaffBoard, type StaffInviteView } from "./StaffBoard";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/dashboard/staff",
}));
vi.mock("./actions", () => ({}));

afterEach(cleanup);

it("[P5-14] a two-step set-up link is named as one and can be cancelled, never re-sent", () => {
  const row = (id: string, kind: StaffInviteView["kind"]): StaffInviteView => ({
    id,
    kind,
    email: `${id}@example.test`,
    role: "staff",
    expiresAt: "2026-12-24T10:00:00.000Z",
    expired: false,
  });
  render(
    <StaffBoard
      shopId="s1"
      team={[]}
      invites={[row("a", "reenrol"), row("b", "join")]}
      awardCapGold={500}
    />,
  );
  const [link, invite] = screen.getAllByTestId("staff-invite-row");
  if (!link || !invite) throw new Error("two rows expected");
  expect(link).toHaveTextContent("Two-step set-up link · Link works until 24 Dec 2026");
  expect(within(link).queryByTestId("staff-invite-resend")).toBeNull();
  expect(within(link).getByTestId("staff-invite-revoke")).toBeInTheDocument();
  expect(invite).toHaveTextContent("Staff · Link works until");
  expect(within(invite).getByTestId("staff-invite-resend")).toBeInTheDocument();
});

it("[P5-14] a non-UK shop's invite ends on its own calendar day", () => {
  render(
    <StaffBoard
      shopId="s1"
      team={[]}
      invites={[
        {
          id: "a",
          kind: "join",
          email: "a@example.test",
          role: "staff",
          expiresAt: "2026-12-24T22:00:00.000Z",
          expired: false,
        },
      ]}
      awardCapGold={500}
      country="SA"
    />,
  );
  expect(screen.getByTestId("staff-invite-row")).toHaveTextContent("Link works until 25 Dec 2026");
});
