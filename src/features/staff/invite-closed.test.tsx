// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InviteFlow } from "./InviteFlow";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
vi.mock("./invite-actions", () => ({
  acceptInviteAction: vi.fn(),
  holdInviteAction: vi.fn(),
  startInviteAccountAction: vi.fn(),
}));

afterEach(cleanup);

/**
 * P2-C close QA (MEDIUM): a used or invalid admin-invite link told the admin to "ask the shop owner". A closed link
 * carries nothing about its invite, so one neutral wording serves shop and admin invites alike.
 */
describe("[P2-15] a closed invite link", () => {
  it("[P2-15] asks the person who invited you for a new one, never the shop owner", () => {
    render(<InviteFlow state={{ kind: "closed" }} tokenInUrl={null} />);
    const closed = screen.getByTestId("invite-closed");
    expect(closed).toHaveTextContent(
      "This link no longer works. Ask the person who invited you, or Moz Rewards, for a new one.",
    );
    expect(closed).not.toHaveTextContent(/shop owner/i);
  });
});
