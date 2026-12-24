// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InboxRow } from "@/server/repos/feedback-inbox";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }) }));

const { FeedbackList } = await import("./FeedbackList");

const at = new Date("2026-12-03T10:00:00Z");
const ROW: InboxRow = {
  id: "0194f0a0-0000-7000-8000-000000000001",
  stars: 2,
  chips: [{ id: "long-wait", label: "Long wait" }],
  note: "The queue was long but the tea was lovely, and the staff kept us posted the whole time.",
  createdAt: at,
  customerName: "Aisha",
  customerLeft: false,
  receipt: null,
  lastVisitAt: at,
  reply: null,
};

describe("[P3-14] feedback list: a row's link is named by who, stars and date, not the whole note", () => {
  it("[P3-14] name, rating and date; 'replied' when there is a reply; the note stays out of the name", () => {
    render(
      <FeedbackList
        rows={[
          ROW,
          { ...ROW, id: "0194f0a0-0000-7000-8000-000000000002", reply: { body: "Thanks", at } },
        ]}
      />,
    );
    const [first, second] = screen.getAllByRole("link");
    expect(first).toHaveAccessibleName("Aisha, 2 out of 5 stars, 3 Dec 2026");
    expect(second).toHaveAccessibleName("Aisha, 2 out of 5 stars, 3 Dec 2026, replied");
    expect(screen.getAllByText(ROW.note ?? "")[0]).toBeVisible();
  });
});

it("[P5-14] a non-UK shop's feedback is dated on its own clock, on screen and in the link's name", () => {
  const late = { ...ROW, createdAt: new Date("2026-12-03T22:00:00Z") };
  render(<FeedbackList rows={[late]} country="SA" />);
  expect(screen.getByRole("link")).toHaveAccessibleName("Aisha, 2 out of 5 stars, 4 Dec 2026");
  expect(screen.getByText("4 Dec 2026")).toBeVisible();
});
