// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InviteFlow, type InviteFlowState } from "./InviteFlow";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
vi.mock("./invite-actions", () => ({
  acceptInviteAction: vi.fn(),
  holdInviteAction: vi.fn(),
  startInviteAccountAction: vi.fn(),
}));

afterEach(cleanup);

const shop = {
  team: "shop",
  shopName: "The Copper Kettle",
  role: "owner",
  email: "a@x.test",
} as const;
const admin = { team: "admin", role: "support", email: "a@x.test" } as const;
const show = (state: InviteFlowState): string => {
  const { container } = render(<InviteFlow state={state} tokenInUrl={null} />);
  return container.textContent;
};

/** P5-14 (fu-A-mfareset step E): a set-up link after a two-step reset is not an invite, and never says it is. */
describe("[P5-14] the invite page under a two-step reset's link", () => {
  it.each([
    ["shop", { ...shop, inviteKind: "reenrol" }],
    ["admin", { ...admin, inviteKind: "reenrol" }],
  ] as const)("[P5-14] %s: no step speaks of an invite, joining or accepting", (_team, view) => {
    for (const state of [
      { kind: "sign-in", ...view },
      { kind: "enrol", ...view },
      { kind: "join", ...view },
      { kind: "other-account", signedInAs: "b@x.test", ...view },
    ] as const) {
      const text = show(state);
      expect(text, state.kind).toContain("Your two-step verification was reset.");
      expect(text, state.kind).not.toMatch(/invite|join|accept/i);
      cleanup();
    }
  });

  it("[P5-14] names the shop, asks for the password only, and ends with Finish", () => {
    const view = { ...shop, inviteKind: "reenrol" } as const;
    expect(show({ kind: "sign-in", ...view })).toContain("The Copper Kettle");
    expect(screen.getByTestId("invite-sign-in")).toHaveTextContent(
      "Sign in with your password first, then connect your authenticator app.",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/staff/sign-in?returnTo=%2Fstaff%2Finvite",
    );
    cleanup();
    show({ kind: "join", ...view });
    expect(screen.getByRole("button", { name: "Finish" })).toBeInTheDocument();
  });

  it("[P5-14] an invite to a shop still says who invites them", () => {
    expect(show({ kind: "sign-in", ...shop, inviteKind: "join" })).toContain(
      "You're invited to join The Copper Kettle as an owner",
    );
    expect(screen.getByRole("link", { name: "Sign in to accept" })).toBeInTheDocument();
  });
});
