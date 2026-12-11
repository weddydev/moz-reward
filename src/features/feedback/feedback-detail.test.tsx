// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxRow } from "@/server/repos/feedback-inbox";

const reply = vi.fn();
const refresh = vi.fn();
const coins = vi.fn();
vi.mock("./actions", () => ({ replyToFeedbackAction: reply }));
vi.mock("@/lib/motion/press", () => ({ celebrate: coins, ripple: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
// P4-04: the report sheet itself is tested on its own (moderation.spec.ts); here only that its button is there.
vi.mock("@/features/moderation/ReportButton", () => ({
  ReportButton: () => <button type="button">Report this feedback</button>,
}));

const { FeedbackDetail } = await import("./FeedbackDetail");

const at = new Date("2026-12-03T10:00:00Z");
const ROW: InboxRow = {
  id: "0194f0a0-0000-7000-8000-000000000001",
  stars: 2,
  chips: [{ id: "long-wait", label: "Long wait" }],
  note: "<script>alert(1)</script> ☕️ شكرا",
  createdAt: at,
  customerName: "Aisha",
  customerLeft: false,
  receipt: null,
  lastVisitAt: at,
  reply: null,
};
const show = (over: Partial<InboxRow> = {}, planLock: string | null = null) =>
  render(
    <FeedbackDetail shopId="shop" row={{ ...ROW, ...over }} planLock={planLock} planLink={true} />,
  );
const send = (text: string): void => {
  fireEvent.change(screen.getByLabelText("Your reply"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
};

describe("[P3-03] a piece of feedback", () => {
  beforeEach(() => {
    reply.mockReset();
    refresh.mockReset();
    coins.mockReset();
  });

  it("[P3-03] shows the customer's words as text", () => {
    const { container } = show();
    expect(screen.getByText(ROW.note ?? "")).toHaveAttribute("dir", "auto");
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByRole("img", { name: "2 out of 5 stars" })).toBeInTheDocument();
  });

  it("[P3-03] the only controls are the reply and (P4-04) the report, for every rating", () => {
    for (const stars of [1, 2, 3, 4, 5]) {
      const { container, unmount } = show({ stars });
      expect([...container.querySelectorAll("a, button")].map((el) => el.textContent)).toEqual([
        "Report this feedback",
        "Send reply",
      ]);
      unmount();
    }
  });

  it("[P3-03] an erased customer is a former member with no reply form", () => {
    show({ customerName: null, note: null, chips: [] });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Former member");
    expect(screen.getByText(/deleted their account/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("[P3-03] a customer who left still shows, with no reply form", () => {
    show({ customerLeft: true });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Aisha");
    expect(screen.getByText(/This customer has left/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send reply" })).toBeNull();
  });

  it("[P3-14] view-as (an admin looking at the shop): no reply form, and it says why", () => {
    render(
      <FeedbackDetail shopId="shop" row={ROW} planLock={null} planLink={false} viewAs={true} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText("Your reply")).toBeNull();
    expect(
      screen.getByText("You’re viewing this shop. Only its own team can reply."),
    ).toBeVisible();
  });

  it("[P3-03] a reply replaces the form, its text escaped", () => {
    const { container } = show({ reply: { body: "<b>Sorry</b>", at } });
    expect(screen.getByText("<b>Sorry</b>")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send reply" })).toBeNull();
  });

  it("[P3-03] a lapsed plan pauses the reply and says why", () => {
    show({}, "Your plan has lapsed.");
    expect(screen.getByRole("note")).toHaveTextContent("Your plan has lapsed.");
    expect(screen.getByRole("button", { name: "Send reply" })).toBeDisabled();
  });

  it("[P3-03] sends the trimmed reply, then shows the stored one", async () => {
    reply.mockResolvedValue({ ok: true, data: { replied: true } });
    show();
    send("  Thank you  ");
    await waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
    expect(reply).toHaveBeenCalledWith({ shopId: "shop", feedbackId: ROW.id, body: "Thank you" });
    expect(screen.getByRole("heading", { name: "Reply" })).toHaveFocus();
    expect(coins).not.toHaveBeenCalled();
  });

  it("[P3-03] an empty reply is never sent", () => {
    show();
    send("   ");
    expect(screen.getByText("Write your reply first.")).toBeInTheDocument();
    expect(reply).not.toHaveBeenCalled();
  });

  it("[P3-03] a colleague was first: the page reloads to show their reply", async () => {
    reply.mockResolvedValue({ ok: false, error: { code: "CONFLICT", message: "Already replied" } });
    show();
    send("Sorry");
    await waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
  });

  it("[P3-03] offline or refused: the text stays and the reason shows", async () => {
    reply.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    show();
    send("Sorry");
    expect(await screen.findByText(/We couldn't reach Moz Rewards/)).toBeInTheDocument();
    reply.mockResolvedValueOnce({
      ok: false,
      error: { code: "PLAN_RESTRICTED", message: "Your plan has lapsed." },
    });
    // The button stays busy until the transition ends, a little after the message shows (CI 47510711257).
    const button = screen.getByRole("button", { name: "Send reply" });
    await waitFor(() => {
      expect(button).not.toHaveAttribute("aria-busy");
    });
    fireEvent.click(button);
    expect(await screen.findByText("Your plan has lapsed.")).toBeInTheDocument();
    expect(screen.getByLabelText("Your reply")).toHaveValue("Sorry");
    expect(refresh).not.toHaveBeenCalled();
  });
});
