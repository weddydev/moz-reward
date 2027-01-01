// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RequestPoints } from "./RequestPoints";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("./actions", () => ({ requestPointsAction: vi.fn() }));

const card = <RequestPoints shopId="shop-1" shopName="Brew & Bloom Café" open={null} userId="u1" />;
const BUTTONS = ["request-points", "request-location-add"];

/** FOLLOWUPS 438: a tap on the server-rendered button, before React owned it, was lost without a word. */
describe("[P5-14] Request points before and after hydration", () => {
  it.each(BUTTONS)("[P5-14] the server HTML's %s waits for hydration at full strength", (id) => {
    const server = document.createElement("div");
    server.innerHTML = renderToString(card);
    const button = within(server).getByTestId(id);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("data-hydrating", "");
  });

  it.each(BUTTONS)("[P5-14] once hydrated %s is enabled and carries no marker", (id) => {
    render(card);
    expect(screen.getByTestId(id)).toBeEnabled();
    expect(screen.getByTestId(id)).not.toHaveAttribute("data-hydrating");
  });
});
