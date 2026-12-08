// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LazyPushExplainer } from "./LazyPushExplainer";

vi.mock("./PushExplainer", () => ({
  PushExplainer: ({ hasPoints }: { hasPoints: boolean }) => (
    <p data-testid="explainer">{hasPoints ? "points" : "none"}</p>
  ),
}));

afterEach(cleanup);

describe("LazyPushExplainer", () => {
  it("[P3-14] renders nothing at first, then the explainer with its props once its code is fetched", async () => {
    const { container } = render(<LazyPushExplainer hasPoints />);
    expect(container.innerHTML).toBe("");
    expect(await screen.findByTestId("explainer")).toHaveTextContent("points");
  });
});
