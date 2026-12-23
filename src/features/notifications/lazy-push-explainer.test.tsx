// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFERS_ACCEPTED_EVENT } from "@/lib/push-support";
import { LazyPushExplainer } from "./LazyPushExplainer";

vi.mock("./PushExplainer", () => ({
  PushExplainer: ({ hasPoints, saidYes }: { hasPoints: boolean; saidYes: boolean }) => (
    <p data-testid="explainer">{`${hasPoints ? "points" : "none"} ${saidYes ? "yes" : "no"}`}</p>
  ),
}));

afterEach(cleanup);

describe("LazyPushExplainer", () => {
  it("[P3-14] renders nothing at first, then the explainer with its props once its code is fetched", async () => {
    const { container } = render(<LazyPushExplainer hasPoints />);
    expect(container.innerHTML).toBe("");
    expect(await screen.findByTestId("explainer")).toHaveTextContent("points no");
  });

  it("[P3-07] without points it waits for a yes to a shop's offers, then offers notifications there", async () => {
    const { container } = render(<LazyPushExplainer />);
    await Promise.resolve();
    expect(container.innerHTML).toBe("");
    act(() => {
      window.dispatchEvent(new Event(OFFERS_ACCEPTED_EVENT));
    });
    expect(await screen.findByTestId("explainer")).toHaveTextContent("none yes");
  });
});
