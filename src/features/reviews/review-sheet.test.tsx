// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import ts from "typescript";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FEEDBACK_QUEUE_KEY } from "./feedback-queue";
import { FeedbackSender } from "./FeedbackSender";
import ReviewSheet from "./ReviewSheet";

const action = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ sendFeedbackAction: action }));
vi.mock("@/components/ui/Toast", () => ({ toast: vi.fn() }));

const SHOP = { id: "shop-1", name: "Brew & Bloom", placeId: "ChIJ123" };
const writeText = vi.fn();
const openTab = vi.fn();
let online = true;

const sheet = (placeId: string | null = SHOP.placeId) =>
  render(
    <ReviewSheet
      shop={{ ...SHOP, placeId }}
      userId="u1"
      receiptId={null}
      open
      onClose={() => undefined}
    />,
  );
const rate = (n: number) => {
  fireEvent.click(screen.getByRole("radio", { name: n === 1 ? "1 star" : `${String(n)} stars` }));
};
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

// jsdom has no media queries, modal dialogs or animations.
beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  Element.prototype.animate = () => ({ cancel: () => {} }) as unknown as Animation;
});

beforeEach(() => {
  online = true;
  localStorage.clear();
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  vi.stubGlobal("open", openTab);
  writeText.mockReset().mockResolvedValue(undefined);
  openTab.mockReset().mockReturnValue({ opener: {} });
  action.mockReset().mockResolvedValue({ ok: true, data: { sent: true } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("[P3-01] COMPLIANCE §1: no review gating", () => {
  it.each([
    ["with a Place ID", SHOP.placeId],
    ["without a Place ID", null],
  ])("[P3-01] the actions are byte-identical for ratings 1 to 5 (%s)", (_name, placeId) => {
    const seen = [1, 2, 3, 4, 5].map((n) => {
      const { unmount } = sheet(placeId);
      rate(n);
      const html = screen.getByTestId("review-actions").outerHTML;
      unmount();
      return html;
    });
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toContain("Send to the shop privately");
    expect(seen[0]?.includes("Post on Google")).toBe(placeId !== null);
  });

  it("[P3-01] nothing in the review code branches on the rating, only on whether there is one", () => {
    const files = [
      "src/features/reviews/ReviewSheet.tsx",
      "src/features/reviews/RateVisit.tsx",
      "src/features/reviews/FeedbackSender.tsx",
      "src/features/reviews/feedback-queue.ts",
      "src/features/reviews/actions.ts",
      "src/components/ui/RatingChoices.tsx",
      "src/lib/feedback.ts",
      "src/server/services/feedback.ts",
      "src/server/repos/feedback.ts",
    ];
    const found: string[] = [];
    const named = (n: ts.Node): boolean =>
      (ts.isIdentifier(n) && /^(rating|stars)$/i.test(n.text)) ||
      (ts.forEachChild(n, (c) => named(c) || undefined) ?? false);
    for (const file of files) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (n: ts.Node): void => {
        const condition =
          ts.isIfStatement(n) || ts.isSwitchStatement(n) || ts.isWhileStatement(n)
            ? n.expression
            : ts.isConditionalExpression(n)
              ? n.condition
              : ts.isBinaryExpression(n) &&
                  /^(&&|\|\||\?\?|[<>]=?|[!=]==?)$/.test(n.operatorToken.getText())
                ? n
                : null;
        // "Not rated yet" (=== 0) and a change of rating (the pop-in's replay) are the same for 1 to 5.
        const text = condition?.getText().replace(/\s+/g, " ") ?? "";
        const neutral = text
          .replaceAll("rating === 0", "")
          .replaceAll("shown.current === rating", "");
        if (condition && named(condition) && /\b(rating|stars)\b/i.test(neutral))
          found.push(`${file}: ${text}`);
        ts.forEachChild(n, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
  });

  it("[P3-01] before a rating the actions can't be reached", () => {
    sheet();
    expect(screen.getByTestId("review-actions").firstElementChild).toHaveAttribute("inert");
  });
});

describe("[P3-01] Post on Google", () => {
  it("[P3-01] copies the note, then opens the shop's review page; nothing is stored", async () => {
    sheet();
    rate(1);
    fireEvent.change(screen.getByLabelText("Add a note (optional)"), {
      target: { value: "Cold coffee" },
    });
    await press("Post on Google");
    expect(writeText).toHaveBeenCalledWith("Cold coffee");
    expect(openTab).toHaveBeenCalledWith(
      "https://search.google.com/local/writereview?placeid=ChIJ123",
      "_blank",
    );
    expect(action).not.toHaveBeenCalled();
  });

  it("[P3-01] clipboard refused: the words to copy and a link are shown", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    sheet();
    rate(5);
    fireEvent.click(screen.getByRole("button", { name: "Clean" }));
    await press("Post on Google");
    expect(screen.getByLabelText("Your review")).toHaveValue("Clean");
    expect(screen.getByRole("link", { name: "Open Google" })).toBeVisible();
  });

  it("[P3-01] pop-up blocked: the link is shown", async () => {
    openTab.mockReturnValue(null);
    sheet();
    rate(3);
    await press("Post on Google");
    expect(screen.getByRole("link", { name: "Open Google" })).toBeVisible();
  });
});

describe("[P3-01] Send to the shop privately", () => {
  it("[P3-01] a double tap sends once; Post on Google stays available", async () => {
    sheet();
    rate(2);
    const button = screen.getByRole("button", { name: "Send to the shop privately" });
    fireEvent.click(button);
    await press("Send to the shop privately");
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Sent to Brew & Bloom. Thank you.");
    expect(screen.getByRole("button", { name: "Post on Google" })).toBeEnabled();
  });

  it("[P3-01] offline: saved with its key and sent once when back online; Google is off with a message", async () => {
    online = false;
    sheet();
    rate(4);
    expect(screen.getByRole("button", { name: "Post on Google" })).toBeDisabled();
    expect(screen.getByText("You need a connection to post on Google.")).toBeVisible();
    await press("Send to the shop privately");
    expect(action).not.toHaveBeenCalled();
    const [saved] = JSON.parse(localStorage.getItem(FEEDBACK_QUEUE_KEY) ?? "[]") as [
      { input: { idempotencyKey: string } },
    ];
    cleanup();
    render(<FeedbackSender userId="u1" />);
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("online"));
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(saved.input);
    expect(localStorage.getItem(FEEDBACK_QUEUE_KEY)).toBeNull();
  });
});
