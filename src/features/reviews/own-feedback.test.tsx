// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OwnFeedback as Row } from "@/server/repos/feedback";
import { OwnFeedback } from "./OwnFeedback";

const ROW: Row = {
  id: "0194f0a0-0000-7000-8000-000000000001",
  stars: 2,
  chips: [{ id: "long-wait", label: "Long wait" }],
  note: "<script>alert(1)</script> شكرا",
  createdAt: new Date("2026-12-03T10:00:00Z"),
  reply: { body: "<img src=x onerror=alert(1)> Sorry", at: new Date("2026-12-04T10:00:00Z") },
};
const show = (over: Partial<Row> = {}) =>
  render(<OwnFeedback shopName="Brew & Bloom" rows={[{ ...ROW, ...over }]} />);

describe("[P3-03] the customer's own feedback", () => {
  it("[P3-03] shows both sides' words as text", () => {
    const { container } = show();
    expect(screen.getByText(ROW.note ?? "")).toHaveAttribute("dir", "auto");
    expect(screen.getByText(ROW.reply?.body ?? "")).toHaveAttribute("dir", "auto");
    expect(screen.getByTestId("own-feedback-reply")).toHaveTextContent(
      /^Brew & Bloom replied · 4 Dec 2026/,
    );
    expect(container.querySelector("script, img[src]")).toBeNull();
  });

  it("[P3-03] is the same for every rating but the stars themselves, with nothing to tap", () => {
    const views = [1, 2, 3, 4, 5].map((stars) => {
      const { container, unmount } = show({ stars });
      expect(screen.getByRole("img", { name: `${String(stars)} out of 5 stars` })).toBeVisible();
      expect(container.querySelector("a, button, input")).toBeNull();
      screen.getByRole("img").remove();
      const html = container.innerHTML;
      unmount();
      return html;
    });
    expect(new Set(views).size).toBe(1);
  });

  it("[P3-03] the shop's reply is a neutral quote, not the warning notice; its date never breaks (P3-A close)", () => {
    show();
    const panel = screen.getByTestId("own-feedback-reply");
    expect(panel).not.toHaveClass("m-note");
    expect(panel).toHaveClass("bg-surface-2", "rounded-md");
    expect(panel.className).not.toMatch(/warning/);
    expect(screen.getByText("4 Dec 2026")).toHaveClass("whitespace-nowrap");
  });

  it("[P3-03] no reply and no note: only the rating and its date", () => {
    show({ note: null, chips: [], reply: null });
    expect(screen.getByRole("listitem")).toHaveTextContent(/^3 Dec 2026$/);
    expect(screen.queryByTestId("own-feedback-reply")).toBeNull();
  });
});

it("[P5-14] feedback to a non-UK shop is dated on that shop's clock, the reply too", () => {
  const late = new Date("2026-12-03T22:00:00Z");
  const row = { ...ROW, createdAt: late, reply: { body: "Thanks", at: late } };
  render(<OwnFeedback shopName="Karak House" rows={[row]} country="SA" />);
  expect(screen.getAllByText("4 Dec 2026")).toHaveLength(2);
});
