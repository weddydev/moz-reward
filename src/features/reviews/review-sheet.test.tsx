// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import ts from "typescript";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activeChips, type FeedbackChip, FEEDBACK_CHIPS, type ReviewChip } from "@/lib/feedback";
import { FEEDBACK_QUEUE_KEY } from "./feedback-queue";
import { FeedbackSender } from "./FeedbackSender";
import ReviewSheet from "./ReviewSheet";

// Whole sheets for every rating: slow on a loaded laptop (KI-395). No test here judges the time.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5000 });

const action = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ sendFeedbackAction: action }));
vi.mock("@/components/ui/Toast", () => ({ toast: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => "/shops/abc",
  useRouter: () => ({ refresh }),
}));
const confirmAdult = vi.hoisted(() => vi.fn());
vi.mock("@/features/age/actions", () => ({ confirmAdultAction: confirmAdult }));

const SHOP = { id: "shop-1", name: "Brew & Bloom", placeId: "ChIJ123" };
const writeText = vi.fn();
const openTab = vi.fn();
let online = true;

/** An admin's edited `review_chips` (P4-09): relabelled, retired and new chips. */
const CUSTOM_LIST: ReviewChip[] = [
  { id: "comfy-sofas", label: "Comfy sofas" },
  { id: "great-coffee", label: "Great coffee", retired: true },
  { id: "lovely-coffee", label: "Lovely coffee" },
  { id: "long-wait", label: "Long wait" },
  { id: "too-cold", label: "Too cold" },
];
const CUSTOM_CHIPS = activeChips(CUSTOM_LIST);

const sheet = (
  placeId: string | null = SHOP.placeId,
  aiHelp = false,
  chipList: readonly FeedbackChip[] = FEEDBACK_CHIPS,
  askAge: { month: number; year: number } | null = null,
) =>
  render(
    <ReviewSheet
      shop={{ ...SHOP, placeId }}
      chipList={chipList}
      userId="u1"
      aiHelp={aiHelp}
      askAge={askAge}
      receiptId={null}
      open
      onClose={() => undefined}
    />,
  );
const pick = (n: number) => {
  fireEvent.click(screen.getByRole("radio", { name: n === 1 ? "1 star" : `${String(n)} stars` }));
};
/** Picks the stars and presses "Submit rating": the pop-up with the chips and the note opens (P5-14 W8). */
const rate = (n: number) => {
  pick(n);
  fireEvent.click(screen.getByRole("button", { name: "Submit rating" }));
};
const ASK = `What could ${SHOP.name} do better?`;
const ask = () => screen.getByRole("dialog", { name: ASK });
const actions = () => screen.getByTestId("review-actions");
/** The message of the "We heard you" step. */
const message = () => screen.getByTestId("review-message");
const HEARD = `Your feedback is with ${SHOP.name} now. Thank you for helping them improve.`;
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

// jsdom has no media queries, modal dialogs or animations.
beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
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
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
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

/** The two ways out of the pop-up. */
const send = () => press("Send to the shop");
const skip = () => press("Skip");
const NOTE = "Add a note (optional)";
const write = (value: string) => {
  fireEvent.change(screen.getByLabelText(NOTE), { target: { value } });
};
const help = () => screen.getByTestId("review-help");
const says = (line: string) =>
  waitFor(() => {
    expect(help()).toHaveTextContent(line);
  });
const fetchDraft = vi.fn<typeof fetch>();
const answer = (body: object, status = 200) => Response.json(body, { status });

describe("[P3-02] review help before the 18+ answer (human, 23 Dec 2026)", () => {
  // The form is a lazy chunk: on a busy machine its first load alone outlasted findBy's 1 s (KI-395).
  beforeAll(async () => {
    await import("@/features/age/AgeCheck");
  });

  const TODAY = { month: 12, year: 2026 };
  const answerAge = async (year: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Confirm your age" }));
    // `lazy()` suspends once even with the module loaded; on a loaded laptop that render outlasted 1 s (KI-395).
    const month = await screen.findByLabelText("Month", undefined, { timeout: 5000 });
    fireEvent.change(month, { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: year } });
    await press("Continue");
    await press("Yes, that's right");
  };

  it.each([1, 2, 3, 4, 5])(
    "[P3-02] %i star: the question is there, and confirming brings the help with the review kept",
    async (stars) => {
      refresh.mockReset();
      confirmAdult.mockReset().mockResolvedValue({ ok: true, data: { outcome: "confirmed" } });
      sheet(SHOP.placeId, false, FEEDBACK_CHIPS, TODAY);
      expect(screen.queryByTestId("review-help")).toBeNull();
      rate(stars);
      write("Warm and quick.");
      await answerAge("1990");
      expect(confirmAdult).toHaveBeenCalledWith({ month: 3, year: 1990 });
      expect(help()).toBeInTheDocument();
      expect(screen.queryByTestId("review-help-age")).toBeNull();
      expect(screen.getByLabelText(NOTE)).toHaveValue("Warm and quick.");
      expect(ask()).toContainElement(document.activeElement as HTMLElement);
      expect(refresh).toHaveBeenCalledOnce();
    },
  );

  it("[P3-02] an under-18 answer says so, brings no help, and both choices still work", async () => {
    confirmAdult.mockReset().mockResolvedValue({ ok: true, data: { outcome: "under_18" } });
    sheet(SHOP.placeId, false, FEEDBACK_CHIPS, TODAY);
    rate(4);
    await answerAge("2012");
    expect(screen.queryByTestId("review-help")).toBeNull();
    expect(screen.queryByTestId("age-form")).toBeNull();
    await skip();
    expect(screen.getByRole("button", { name: "Post on Google" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send to the shop privately" })).toBeEnabled();
  });

  it("[P3-02] nothing is asked when the help is off", () => {
    sheet(SHOP.placeId);
    rate(4);
    expect(screen.queryByRole("button", { name: "Confirm your age" })).toBeNull();
  });
});

describe("[P3-01] what Google needs from the customer (human, 23 Dec 2026)", () => {
  it.each([1, 2, 3, 4, 5])(
    "[P3-01] %i star: the same line before Google is pressed, after Send and after Skip",
    async (stars) => {
      for (const [words, line] of [
        ["", "Google opens in a new tab. Press Post there."],
        ["Warm and quick.", "Google opens in a new tab. Paste your words, then press Post."],
      ] as const)
        for (const next of [send, skip]) {
          const { unmount } = sheet();
          rate(stars);
          expect(screen.queryByTestId("review-google-hint")).toBeNull();
          write(words);
          await next();
          expect(screen.getByTestId("review-google-hint")).toHaveTextContent(line);
          unmount();
          localStorage.clear();
        }
    },
  );

  it("[P3-01] no line for a shop that isn't on Google", async () => {
    sheet(null);
    rate(5);
    await skip();
    expect(screen.queryByTestId("review-google-hint")).toBeNull();
  });
});

describe("[P3-01] a Submit step before the choices (fix-qa-1212 Customer 8)", () => {
  it("[fix-qa-1212] Submit is off until a star is picked; the pop-up opens only once it's pressed", () => {
    sheet(SHOP.placeId);
    const submit = screen.getByRole("button", { name: "Submit rating" });
    expect(submit).toBeDisabled();
    pick(2);
    expect(submit).toBeEnabled();
    expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
    expect(screen.queryByLabelText(NOTE)).toBeNull();
    fireEvent.click(submit);
    expect(ask()).toContainElement(screen.getByLabelText(NOTE));
    expect(screen.queryByRole("button", { name: "Post on Google" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send to the shop privately" })).toBeNull();
  });

  it("[fix-qa-1212] before Submit the footer is byte-identical for ratings 1 to 5 too", () => {
    const seen = [1, 2, 3, 4, 5].map((n) => {
      const { unmount } = sheet(SHOP.placeId);
      pick(n);
      const html = actions().outerHTML;
      unmount();
      localStorage.clear(); // a fresh sheet per rating: no kept draft from the one before
      return html;
    });
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toContain("Submit rating");
    expect(seen[0]).not.toContain("Post on Google");
    expect(seen[0]).not.toContain("Send to the shop privately");
  });
});

/** The dialog without React's per-mount ids and without the stars' own row, which shows the rating. */
const plain = (dialog: HTMLElement) => dialog.outerHTML.replaceAll(/_r_\w+_/g, "id");
const OFFLINE = "You’re offline. Your feedback is saved and will be sent when you’re back online.";

describe("[P5-14] W8: the shop hears first (rating flow, human 27 Dec 2026)", () => {
  it.each([
    ["with a Place ID", SHOP.placeId],
    ["without a Place ID", null],
  ])(
    "[P5-14] W8: the pop-up and the step after Send are byte-identical for ratings 1 to 5 (%s)",
    async (_name, placeId) => {
      const seen: string[] = [];
      for (const n of [1, 2, 3, 4, 5]) {
        const { unmount } = sheet(placeId);
        rate(n);
        const popUp = plain(ask());
        await send();
        expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
        // The whole sheet: title, icon, words, buttons and their order.
        seen.push(popUp + plain(screen.getByRole("dialog", { name: "We heard you" })));
        expect(message()).toHaveTextContent(HEARD);
        expect(screen.queryByRole("button", { name: "Post on Google" }) !== null).toBe(
          placeId !== null,
        );
        expect(screen.queryByRole("button", { name: "Send to the shop privately" })).toBeNull();
        unmount();
      }
      expect(new Set(seen).size).toBe(1);
    },
  );

  it("[P5-14] W8: the pop-up's two buttons, in one row of equals: Send to the shop, Skip", () => {
    sheet();
    rate(3);
    const row = screen.getByTestId("review-ask-actions").querySelector(".m-rate-actions");
    expect([...(row?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
      "Send to the shop",
      "Skip",
    ]);
    expect(row).not.toHaveAttribute("style");
  });

  it("[P5-14] W8: after Skip, the two equal choices; nothing was sent", async () => {
    sheet();
    rate(3);
    await skip();
    expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
    const row = actions().querySelector(".m-rate-actions");
    expect([...(row?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
      "Post on Google",
      "Send to the shop privately",
    ]);
    expect(row).not.toHaveAttribute("style");
    expect(action).not.toHaveBeenCalled();
  });

  it("[P5-14] W8: Send sends the chips and the note once; Google then copies the same words", async () => {
    sheet();
    rate(1);
    fireEvent.click(screen.getByRole("button", { name: "Clean" }));
    write("Cold tea");
    fireEvent.click(screen.getByRole("button", { name: "Send to the shop" }));
    await send();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ stars: 1, note: "Cold tea" }));
    await press("Post on Google");
    expect(writeText).toHaveBeenCalledWith("Cold tea");
    expect(openTab).toHaveBeenCalledOnce();
  });

  it.each([
    ["Send", send, () => message()],
    ["Skip", skip, () => actions()],
  ])("[P5-14] W8: after %s focus is on what came next", async (_name, next, target) => {
    sheet();
    rate(2);
    await next();
    await waitFor(() => {
      expect(document.activeElement).toBe(target());
    });
  });

  it("[P5-14] W8: closing the pop-up goes back to the stars with the words kept", async () => {
    sheet();
    rate(2);
    write("Cold tea");
    fireEvent.keyDown(ask(), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
    });
    const submit = screen.getByRole("button", { name: "Submit rating" });
    expect(document.activeElement).toBe(submit);
    rate(4);
    expect(screen.getByLabelText(NOTE)).toHaveValue("Cold tea");
    await send();
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ stars: 4, note: "Cold tea" }));
  });

  it("[P5-14] W8: a refused send stays in the pop-up with its reason; Skip clears it", async () => {
    action.mockResolvedValue({
      ok: false,
      error: { code: "FORBIDDEN", message: "You can’t rate this shop." },
    });
    sheet();
    rate(5);
    write("Fine");
    await send();
    expect(ask()).toHaveTextContent("You can’t rate this shop.");
    expect(screen.getByLabelText(NOTE)).toHaveValue("Fine");
    await skip();
    expect(actions()).not.toHaveTextContent("You can’t rate this shop.");
    expect(screen.getByRole("button", { name: "Send to the shop privately" })).toBeEnabled();
  });

  it("[P5-14] W8: offline it says it will be sent, not that the shop has it, for ratings 1 to 5", async () => {
    online = false;
    const seen: string[] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const { unmount } = sheet();
      rate(n);
      await send();
      expect(message()).toHaveTextContent(OFFLINE);
      expect(screen.queryByText("We heard you")).toBeNull();
      expect(screen.getByRole("button", { name: "Post on Google" })).toBeDisabled();
      seen.push(plain(screen.getByRole("dialog", { name: "Your feedback is saved" })));
      unmount();
      localStorage.clear();
    }
    expect(new Set(seen).size).toBe(1);
  });

  it("[P5-14] W8: offline and the phone can't save it: the pop-up stays and says so", async () => {
    online = false;
    sheet();
    rate(3);
    write("Fine");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await send();
    expect(ask()).toHaveTextContent("You’re offline. Check your connection and try again.");
    expect(screen.getByLabelText(NOTE)).toHaveValue("Fine");
  });

  it("[P5-14] W8: a kept draft with words reopens the pop-up, with stars only the stars, for ratings 1 to 5", () => {
    for (const n of [1, 2, 3, 4, 5]) {
      let page = sheet();
      pick(n);
      page.unmount(); // a refresh: the draft stays on the device
      page = sheet();
      expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
      expect(screen.getByRole("button", { name: "Submit rating" })).toBeEnabled();
      rate(n);
      write("Half a thought");
      page.unmount();
      page = sheet();
      expect(ask()).toBeInTheDocument();
      expect(screen.getByLabelText(NOTE)).toHaveValue("Half a thought");
      page.unmount();
      localStorage.clear();
    }
  });
});

describe("[P3-01] COMPLIANCE §1: no review gating", () => {
  it.each([
    ["with a Place ID", SHOP.placeId],
    ["without a Place ID", null],
  ])("[P3-01] the actions are byte-identical for ratings 1 to 5 (%s)", async (_name, placeId) => {
    const seen: string[] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const { unmount } = sheet(placeId);
      rate(n);
      await skip();
      expect(screen.queryByRole("button", { name: "Submit rating" })).toBeNull();
      const html = actions().outerHTML;
      unmount();
      // A fresh sheet per rating: each goes stars → Submit (a kept draft has its own test above).
      localStorage.clear();
      seen.push(html);
    }
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toContain("Send to the shop privately");
    expect(seen[0]?.includes("Post on Google")).toBe(placeId !== null);
  });

  it.each([
    ["a shop on Google", SHOP.placeId, ["Post on Google", "Send to the shop privately"]],
    ["the Play review shop, not on Google", null, ["Send to the shop privately"]],
  ])(
    "[P5-13] W7: the same options in the same order for ratings 1 to 5, after Skip and after Send (%s)",
    async (_name, placeId, all) => {
      const buttons = () =>
        [...(screen.queryByTestId("review-actions")?.querySelectorAll("button") ?? [])].map(
          (b) => b.textContent,
        );
      for (const leave of [skip, send]) {
        // Sent: the shop has it already, so only Google is left.
        const left = leave === skip ? all : all.filter((name) => name === "Post on Google");
        for (const n of [1, 2, 3, 4, 5]) {
          const { unmount } = sheet(placeId);
          rate(n);
          await leave();
          expect(buttons(), `${String(n)} stars`).toEqual(left);
          unmount();
          localStorage.clear();
        }
      }
    },
  );

  it("[P4-09] with an admin's chip list: the actions and the chips are byte-identical for ratings 1 to 5", () => {
    const seen = [1, 2, 3, 4, 5].map((n) => {
      const { unmount } = sheet(SHOP.placeId, false, CUSTOM_CHIPS);
      rate(n);
      fireEvent.click(screen.getByRole("button", { name: "Too cold" }));
      const chips = screen.getByRole("group", { name: "What stood out?" }).outerHTML;
      const html = chips + screen.getByTestId("review-ask-actions").outerHTML + actions().outerHTML;
      unmount();
      localStorage.clear();
      return html;
    });
    expect(new Set(seen).size).toBe(1);
    // Active chips only, in the admin's order: the retired one is off the sheet.
    const { unmount } = sheet(SHOP.placeId, false, CUSTOM_CHIPS);
    rate(3);
    const shown = screen.getByRole("group", { name: "What stood out?" }).querySelectorAll("button");
    expect([...shown].map((b) => b.textContent)).toEqual([
      "Comfy sofas",
      "Lovely coffee",
      "Long wait",
      "Too cold",
    ]);
    unmount();
  });

  it("[P4-09] Post on Google copies the chosen chips' labels from the admin's list", async () => {
    sheet(SHOP.placeId, false, CUSTOM_CHIPS);
    rate(2);
    fireEvent.click(screen.getByRole("button", { name: "Too cold" }));
    fireEvent.click(screen.getByRole("button", { name: "Comfy sofas" }));
    await skip();
    await press("Post on Google");
    expect(writeText).toHaveBeenCalledWith("Comfy sofas, Too cold");
  });

  it("[P3-01] nothing in the review code branches on the rating, only on whether there is one", () => {
    const files = [
      "src/features/reviews/ReviewSheet.tsx",
      "src/features/reviews/ReviewHelp.tsx",
      "src/features/reviews/RateVisit.tsx",
      "src/features/reviews/OwnFeedback.tsx",
      "src/features/reviews/FeedbackSender.tsx",
      "src/features/reviews/feedback-queue.ts",
      "src/features/reviews/review-draft.ts",
      "src/features/reviews/actions.ts",
      "src/components/ui/RatingChoices.tsx",
      "src/lib/feedback.ts",
      "src/server/services/feedback.ts",
      "src/server/repos/feedback.ts",
      "src/app/api/me/review-help/route.ts",
      "src/server/services/review-help-route.ts",
      "src/server/services/review-help.ts",
      "src/server/services/review-help-limit.ts",
      "src/server/services/review-help-daily.ts",
      "src/server/repos/review-help.ts",
      "src/server/review-help/filter.ts",
      "src/server/integrations/ai/index.ts",
      "src/server/integrations/ai/draft-writer.ts",
      // P4-09: the chip list the sheet shows and the services read.
      "src/lib/content-settings.ts",
      "src/server/services/content-settings.ts",
      "src/server/db/demo-engagement.ts",
      "src/app/(customer)/(pages)/shops/[id]/page.tsx",
      // fix-qa-1212 Visitor 1: the landing page's sheet for a signed-out visitor.
      "src/app/(public)/s/[code]/page.tsx",
      "src/features/landing/ShopLanding.tsx",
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
          .replaceAll("review.stars === 0", "")
          .replaceAll("draft.stars === 0", "")
          // Submit is off until a star is picked (fix-qa-1212 Customer 8): any star 1 to 5 turns it on alike.
          .replaceAll(/(?<![\w$.])stars === 0(?![\w.])/g, "")
          // No kept draft: the sheet starts unrated.
          .replaceAll("draft?.stars ?? 0", "")
          // The kept draft's shape check: 0 to 5, every value alike.
          .replaceAll("isScore(d.stars)", "")
          .replaceAll("shown.current === rating", "");
        if (condition && named(condition) && /\b(rating|stars)\b/i.test(neutral))
          found.push(`${file}: ${text}`);
        ts.forEachChild(n, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
  });

  it("[P3-02] review help is byte-identical for ratings 1 to 5: ready, writing, drafted and failed", async () => {
    vi.stubGlobal("fetch", fetchDraft);
    const seen: string[][] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const states: string[] = [];
      const { unmount } = sheet(SHOP.placeId, true);
      rate(n);
      const snap = () => {
        states.push(help().outerHTML + screen.getByTestId("review-ask-actions").outerHTML);
      };
      snap();
      write("Cold tea");
      snap();
      for (const res of [
        answer({ error: { message: "No." } }, 503),
        answer({ data: { draft: "Cold." } }),
      ]) {
        let done!: (r: Response) => void;
        fetchDraft.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
        await press("Help me write it");
        snap();
        done(res);
        await waitFor(() => {
          expect(help()).not.toHaveTextContent("Writing");
        });
        snap();
      }
      unmount();
      localStorage.clear(); // an unmount is a refresh: the next rating starts from a fresh sheet
      seen.push(states);
    }
    expect(new Set(seen.map((s) => s.join("\n"))).size).toBe(1);
    expect(new Set(seen[0]).size).toBe(5); // "writing" comes twice
  });

  it("[P3-01] before a rating the actions can't be reached", () => {
    sheet();
    const footer = screen.getByTestId("review-actions");
    // fix-qa-1212 Customer 8: not drawn at all before Submit (stronger than the inert row they replace).
    expect(footer.querySelector(".m-rate-actions")).toBeNull();
    expect(footer).not.toHaveTextContent("Post on Google");
    expect(footer).not.toHaveTextContent("Send to the shop privately");
    const submit = screen.getByRole("button", { name: "Submit rating" });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(footer.querySelector(".m-rate-actions")).toBeNull();
    expect(screen.queryByRole("button", { name: "Post on Google" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send to the shop privately" })).toBeNull();
  });
});

const SIGN_IN = "/sign-in?returnTo=%2Fshops%2Fshop-1%3Frate%3D1";
/** A signed-out visitor on the shop's landing page (fix-qa-1212 Visitor 1). */
const visitorSheet = (placeId: string | null = SHOP.placeId, aiHelp = false) =>
  render(
    <ReviewSheet
      shop={{ ...SHOP, placeId }}
      chipList={FEEDBACK_CHIPS}
      userId={null}
      aiHelp={aiHelp}
      visitorSignIn={SIGN_IN}
      receiptId={null}
      open
      onClose={() => undefined}
    />,
  );

describe("[P3-01] a visitor rates without signing in (fix-qa-1212 Visitor 1)", () => {
  it.each([
    ["with a Place ID", SHOP.placeId],
    ["without a Place ID", null],
  ])(
    "[fix-qa-1212] the actions, and what sending privately says, are byte-identical for ratings 1 to 5 (%s)",
    async (_name, placeId) => {
      const seen: string[] = [];
      for (const n of [1, 2, 3, 4, 5]) {
        const { unmount } = visitorSheet(placeId);
        rate(n);
        const asked = () => screen.getByTestId("review-ask-actions");
        const before = asked().outerHTML;
        await send();
        expect(asked()).toHaveTextContent(`Sign in to send this to ${SHOP.name} privately.`);
        const inPopUp = before + asked().outerHTML;
        // Skip goes on without an account, to the same choices.
        await skip();
        const choices = actions().outerHTML;
        expect(actions()).not.toHaveTextContent("Sign in");
        await press("Send to the shop privately");
        expect(actions()).toHaveTextContent(`Sign in to send this to ${SHOP.name} privately.`);
        seen.push(inPopUp + choices + actions().outerHTML);
        unmount();
      }
      expect(new Set(seen).size).toBe(1);
      expect(seen[0]).toContain("Send to the shop privately");
      expect(seen[0]?.includes("Post on Google")).toBe(placeId !== null);
      // Nothing is sent without an account.
      expect(action).not.toHaveBeenCalled();
    },
  );

  it("[fix-qa-1212] sending privately links to sign-in, back to the shop page's sheet; nothing is kept on the device", async () => {
    visitorSheet();
    rate(2);
    fireEvent.change(screen.getByLabelText(NOTE), { target: { value: "Cold tea" } });
    await send();
    expect(screen.getByTestId("review-visitor-sign-in")).toHaveAttribute("href", SIGN_IN);
    expect(action).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it("[fix-qa-1212] a visitor never gets review help (18+ members only), even if a caller passes it on", () => {
    visitorSheet(SHOP.placeId, true);
    rate(3);
    expect(screen.queryByTestId("review-help")).toBeNull();
    expect(screen.queryByRole("button", { name: /Help me write it/ })).toBeNull();
    expect(screen.getByTestId("review-visitor-help")).toHaveTextContent(
      "Want help writing it? Sign in to use review help.",
    );
    expect(screen.getByTestId("review-visitor-help").querySelector("a")).toHaveAttribute(
      "href",
      SIGN_IN,
    );
  });

  it("[fix-qa-1212] Post on Google works without an account", async () => {
    visitorSheet();
    rate(4);
    fireEvent.change(screen.getByLabelText(NOTE), { target: { value: "Lovely" } });
    await skip();
    await press("Post on Google");
    expect(writeText).toHaveBeenCalledWith("Lovely");
    expect(openTab).toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });
});

describe("[P3-01] Post on Google", () => {
  it("[P3-01] copies the note, then opens the shop's review page; nothing is stored", async () => {
    sheet();
    rate(1);
    fireEvent.change(screen.getByLabelText("Add a note (optional)"), {
      target: { value: "Cold coffee" },
    });
    await skip();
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
    await skip();
    await press("Post on Google");
    expect(screen.getByLabelText("Your review")).toHaveValue("Clean");
    expect(screen.getByRole("link", { name: "Open Google" })).toBeVisible();
  });

  it("[P3-01] pop-up blocked: the link is shown", async () => {
    openTab.mockReturnValue(null);
    sheet();
    rate(3);
    await skip();
    await press("Post on Google");
    expect(screen.getByRole("link", { name: "Open Google" })).toBeVisible();
  });

  // C-207 (H-62): Google's link carries neither stars nor words, so the sheet says what is left there.
  it.each([
    [
      "words copied",
      "Cold coffee",
      true,
      "Your words are copied. On Google, choose N out of 5 stars, paste, then Post.",
    ],
    ["no words", "", true, "On Google, choose N out of 5 stars, then Post."],
    [
      "clipboard refused",
      "Cold coffee",
      false,
      "Copy your words, then open Google: choose N out of 5 stars, paste, then Post.",
    ],
  ])(
    "[P3-01] C-207 %s: the stars to choose on Google, the same for ratings 1 to 5 but N",
    async (_name, words, allowed, line) => {
      if (!allowed) writeText.mockRejectedValue(new Error("denied"));
      const seen: string[] = [];
      for (const n of [1, 2, 3, 4, 5]) {
        const { unmount } = sheet();
        rate(n);
        write(words);
        await skip();
        await press("Post on Google");
        expect(screen.getByRole("status")).toHaveTextContent(
          line.replace("N out of 5", `${String(n)} out of 5`),
        );
        seen.push(
          screen
            .getByTestId("review-actions")
            .outerHTML.replace(`${String(n)} out of 5`, "N out of 5")
            // React's generated field ids differ per mount, not per rating.
            .replaceAll(/_r_\w+_/g, "id"),
        );
        unmount();
      }
      expect(new Set(seen).size).toBe(1);
    },
  );
});

describe("[P3-01] Send to the shop privately", () => {
  it("[P3-01] a double tap sends once; Post on Google stays available", async () => {
    sheet();
    rate(2);
    await skip();
    const button = screen.getByRole("button", { name: "Send to the shop privately" });
    fireEvent.click(button);
    await press("Send to the shop privately");
    expect(action).toHaveBeenCalledTimes(1);
    expect(message()).toHaveTextContent(HEARD);
    expect(screen.getByRole("button", { name: "Post on Google" })).toBeEnabled();
  });

  it.each([
    ["with a Place ID", SHOP.placeId],
    ["without a Place ID", null],
  ])(
    "[P3-01] after a send, focus moves from the button to the message, for every rating (%s)",
    async (_name, placeId) => {
      for (const n of [1, 2, 3, 4, 5]) {
        const { unmount } = sheet(placeId);
        rate(n);
        await skip();
        const button = screen.getByRole("button", { name: "Send to the shop privately" });
        button.focus();
        await press("Send to the shop privately");
        expect(button).not.toBeInTheDocument();
        await waitFor(() => {
          expect(document.activeElement).toBe(message());
        });
        expect(message()).toHaveAttribute("tabindex", "-1");
        unmount();
      }
    },
  );

  it("[P3-01] a send that finishes after the customer moved on leaves their focus alone", async () => {
    sheet();
    rate(3);
    await skip();
    screen.getByRole("button", { name: "Send to the shop privately" }).focus();
    let resolve: (v: unknown) => void = () => undefined;
    action.mockReturnValue(new Promise((r) => (resolve = r)));
    await press("Send to the shop privately");
    const google = screen.getByRole("button", { name: "Post on Google" });
    google.focus();
    await act(async () => {
      resolve({ ok: true, data: { sent: true } });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(message()).toHaveTextContent(HEARD);
    expect(document.activeElement).toBe(google);
  });

  it("[P3-01] offline: saved with its key and sent once when back online; Google is off with a message", async () => {
    online = false;
    sheet();
    rate(4);
    await skip();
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

describe("[P3-14] Send privately: what the sheet says while and after it sends (P3-A close QA)", () => {
  it("[P3-14] while a send is in flight the status says so; Post on Google stays available", async () => {
    sheet();
    rate(3);
    let resolve: (v: unknown) => void = () => undefined;
    action.mockReturnValue(new Promise((r) => (resolve = r)));
    await send();
    expect(ask()).toHaveTextContent("Sending…");
    await skip();
    expect(screen.getByRole("status")).toHaveTextContent("Sending…");
    expect(screen.getByRole("button", { name: "Post on Google" })).toBeEnabled();
    await act(async () => {
      resolve({ ok: true, data: { sent: true } });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(message()).toHaveTextContent(HEARD);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("[P3-14] saved offline, then sent by the queue: the open sheet stops saying it is offline", async () => {
    online = false;
    render(
      <>
        <FeedbackSender userId="u1" />
        <ReviewSheet
          shop={SHOP}
          chipList={FEEDBACK_CHIPS}
          userId="u1"
          aiHelp={false}
          receiptId={null}
          open
          onClose={() => undefined}
        />
      </>,
    );
    rate(4);
    await send();
    expect(message()).toHaveTextContent("You’re offline. Your feedback is saved");
    expect(screen.queryByRole("dialog", { name: "We heard you" })).toBeNull();
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(action).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(message()).toHaveTextContent(HEARD);
    });
    expect(screen.getByRole("dialog", { name: "We heard you" })).toBeInTheDocument();
  });

  it("[P3-14] saved offline, then refused when sent: the sheet shows why and the choice works again", async () => {
    online = false;
    render(
      <>
        <FeedbackSender userId="u1" />
        <ReviewSheet
          shop={SHOP}
          chipList={FEEDBACK_CHIPS}
          userId="u1"
          aiHelp={false}
          receiptId={null}
          open
          onClose={() => undefined}
        />
      </>,
    );
    rate(1);
    await send();
    action.mockResolvedValue({
      ok: false,
      error: { code: "FORBIDDEN", message: "You can’t rate this shop." },
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("You can’t rate this shop.");
    });
    expect(screen.getByRole("button", { name: "Send to the shop privately" })).toBeEnabled();
  });

  it("[P3-14] session ended: the note is saved with its key, a Sign in link comes back here, and it goes once signed in", async () => {
    // A week-old note of this account and another account's leftover go with this save (shared phone).
    const old = (userId: string) => ({
      userId,
      at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
      input: {
        shopId: "abc",
        stars: 1,
        chips: [],
        note: "old",
        receiptId: null,
        idempotencyKey: `k-${userId}`,
      },
    });
    localStorage.setItem(FEEDBACK_QUEUE_KEY, JSON.stringify([old("u1"), old("u2")]));
    sheet();
    rate(2);
    write("Cold coffee");
    await skip();
    action.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
    });
    await press("Send to the shop privately");
    expect(message()).toHaveTextContent(
      "Please sign in to continue. Your feedback is saved and will be sent once you’re signed in.",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in?returnTo=%2Fshops%2Fabc",
    );
    expect(screen.queryByRole("button", { name: "Send to the shop privately" })).toBeNull();
    const queue = JSON.parse(localStorage.getItem(FEEDBACK_QUEUE_KEY) ?? "[]") as {
      userId: string;
      input: { note: string; idempotencyKey: string };
    }[];
    expect(queue).toHaveLength(1);
    const [saved] = queue;
    const sentKey = (action.mock.calls[0]?.[0] as { idempotencyKey: string }).idempotencyKey;
    expect(saved).toMatchObject({
      userId: "u1",
      input: { note: "Cold coffee", idempotencyKey: sentKey },
    });
    // Back from signing in (same account): the customer layout's sender sends it with the same key.
    cleanup();
    action.mockReset().mockResolvedValue({ ok: true, data: { sent: true } });
    render(<FeedbackSender userId="u1" />);
    await waitFor(() => {
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: sentKey }));
    });
    await waitFor(() => {
      expect(localStorage.getItem(FEEDBACK_QUEUE_KEY)).toBeNull();
    });
  });
});

describe("[P3-14] a refresh keeps the half-written review (FOLLOWUPS #184)", () => {
  const keyOf = () => (action.mock.calls.at(-1)?.[0] as { idempotencyKey: string }).idempotencyKey;
  const chip = (name: string) => screen.getByRole("button", { name });

  it("[P3-14] stars, chips and note come back after a reload, with the same key", async () => {
    let page = sheet();
    rate(4);
    fireEvent.click(chip("Great coffee"));
    write("Lovely flat white");
    page.unmount(); // the page went away (a refresh): no close
    page = sheet();
    await waitFor(() => {
      expect(screen.getByLabelText(NOTE)).toHaveValue("Lovely flat white");
    });
    expect(screen.getByRole("radio", { name: "4 stars" })).toBeChecked();
    expect(chip("Great coffee")).toHaveAttribute("aria-pressed", "true");
    await send();
    const first = keyOf();
    page.unmount();
    // Sent: nothing comes back, and a fresh sheet has a fresh key.
    sheet();
    expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
    rate(4);
    expect(screen.getByLabelText(NOTE)).toHaveValue("");
    await send();
    expect(keyOf()).not.toBe(first);
  });

  it("[P3-14] a send in flight when the page went reuses its key after the reload, so it can't arrive twice", async () => {
    action.mockReturnValueOnce(new Promise(() => undefined));
    const page = sheet();
    rate(2);
    write("Cold");
    await send();
    const first = keyOf();
    page.unmount();
    sheet();
    await waitFor(() => {
      expect(screen.getByLabelText(NOTE)).toHaveValue("Cold");
    });
    await send();
    expect(keyOf()).toBe(first);
  });

  it("[P3-14] closing the sheet lets the draft go; another account never gets it", async () => {
    const props = {
      shop: SHOP,
      chipList: FEEDBACK_CHIPS,
      userId: "u1",
      aiHelp: false,
      receiptId: null,
      onClose: () => undefined,
    };
    const page = render(<ReviewSheet {...props} open />);
    rate(3);
    write("Fine");
    await waitFor(() => {
      expect(localStorage.length).toBe(1);
    });
    page.rerender(<ReviewSheet {...props} open={false} />);
    await waitFor(() => {
      expect(localStorage.length).toBe(0);
    });
    page.unmount();

    const mine = sheet();
    rate(3);
    write("Mine");
    mine.unmount();
    render(<ReviewSheet {...props} userId="u2" open />);
    await waitFor(() => {
      expect(localStorage.length).toBe(0);
    });
    expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
    rate(3);
    expect(screen.getByLabelText(NOTE)).toHaveValue("");
  });
});

describe("[P3-02] Help me write it", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchDraft);
    fetchDraft
      .mockReset()
      .mockImplementation(() =>
        Promise.resolve(answer({ data: { draft: "The tea was cold. <b>Sorry</b>" } })),
      );
  });
  const button = () => screen.getByRole("button", { name: "Help me write it" });
  const draft = async () => {
    await press("Help me write it");
    await says("The draft is in your note.");
    expect(screen.getByTestId("review-help-mark")).toHaveTextContent(
      "Suggested wording, edit it to make it yours.",
    );
  };
  const sent = () => (action.mock.calls.at(-1)?.[0] ?? {}) as { note: string; aiUsed: boolean };

  it("[P3-02] isn't there without the flag or the 18+ confirmation", () => {
    sheet();
    rate(5);
    expect(screen.queryByTestId("review-help")).toBeNull();
  });

  it("[P3-02] needs a chip or a note that isn't blank", () => {
    sheet(SHOP.placeId, true);
    rate(3);
    expect(button()).toBeDisabled();
    write("Cold tea");
    expect(button()).toBeEnabled();
    write("  ");
    expect(button()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Clean" }));
    expect(button()).toBeEnabled();
  });

  it("[P3-14] past the daily limit (429) the button turns off and says why, even after an edit (P3-A close QA)", async () => {
    // jsdom has no scrollIntoView (offers-board.test.tsx does the same).
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    fetchDraft.mockImplementation(() =>
      Promise.resolve(answer({ error: { message: "That's today's drafts used up." } }, 429)),
    );
    sheet(SHOP.placeId, true);
    rate(4);
    write("Lovely tea");
    await press("Help me write it");
    await says("That's today's drafts used up.");
    expect(button()).toBeDisabled();
    write("Lovely tea, kind staff");
    expect(button()).toBeDisabled();
    expect(fetchDraft).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
    });
  });

  it("[P3-14] the note follows the writer's direction (dir=auto, P3-A close QA)", () => {
    sheet(SHOP.placeId, true);
    rate(3);
    expect(screen.getByLabelText(NOTE)).toHaveAttribute("dir", "auto");
  });

  it("[P3-02] the draft is plain text in the note; undo brings the customer's own words back", async () => {
    sheet(SHOP.placeId, true);
    rate(1);
    write("Cold tea");
    await draft();
    expect(screen.getByLabelText(NOTE)).toHaveValue("The tea was cold. <b>Sorry</b>");
    expect(screen.getByRole("radio", { name: "1 star" })).toBeChecked();
    write("The tea was cold, sorry.");
    await press("Undo the draft");
    expect(screen.getByLabelText(NOTE)).toHaveValue("Cold tea");
    expect(help()).toHaveTextContent("Your own words are back.");
    expect(button()).toBeEnabled();
  });

  it("[P3-02] Post on Google copies the draft and stores nothing", async () => {
    sheet(SHOP.placeId, true);
    rate(1);
    write("Cold tea");
    await draft();
    await skip();
    await press("Post on Google");
    expect(writeText).toHaveBeenCalledWith("The tea was cold. <b>Sorry</b>");
    expect(action).not.toHaveBeenCalled();
    expect(fetchDraft).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["used, then edited", true, ["The tea was cold!"]],
    ["cleared, then typed by hand", false, ["", "My own"]],
    ["cleared", false, [""]],
  ])("[P3-02] a draft %s: aiUsed is %s", async (_, aiUsed, typed) => {
    sheet(SHOP.placeId, true);
    rate(2);
    write("Cold tea");
    await draft();
    typed.forEach(write);
    await send();
    expect(sent()).toMatchObject({ note: typed.at(-1), aiUsed });
  });

  it("[P3-02] a draft undone, or never asked for: aiUsed is false", async () => {
    for (const undone of [true, false]) {
      const { unmount } = sheet(SHOP.placeId, true);
      rate(2);
      write("Cold tea");
      if (undone) {
        await draft();
        await press("Undo the draft");
      }
      await send();
      expect(sent()).toMatchObject({ note: "Cold tea", aiUsed: false });
      unmount();
    }
  });

  it("[P3-02] while a draft is slow newer words are kept, and Send and Skip still work", async () => {
    let done!: (r: Response) => void;
    fetchDraft.mockReturnValue(new Promise((resolve) => (done = resolve)));
    sheet(SHOP.placeId, true);
    rate(1);
    write("Cold tea");
    await press("Help me write it");
    write("Cold tea and cake");
    for (const name of ["Send to the shop", "Skip"])
      expect(screen.getByRole("button", { name })).toBeEnabled();
    done(answer({ data: { draft: "Late." } }));
    await says("we left it as it is");
    expect(screen.getByLabelText(NOTE)).toHaveValue("Cold tea and cake");
    // One still on its way when the customer sends is dropped.
    fetchDraft.mockReturnValue(new Promise((resolve) => (done = resolve)));
    await press("Help me write it");
    await send();
    expect(sent()).toMatchObject({ note: "Cold tea and cake", aiUsed: false });
    done(answer({ data: { draft: "Later." } }));
    await press("Post on Google");
    expect(writeText).toHaveBeenCalledWith("Cold tea and cake");
  });

  it.each([
    ["refused", () => Promise.resolve(answer({ error: { message: "Used up." } }, 429)), "Used up."],
    ["no answer", () => Promise.reject(new TypeError("offline")), "You can type your own."],
    ["not JSON", () => Promise.resolve(new Response("<html>", { status: 502 })), "You can type"],
  ])("[P3-02] a failed draft (%s) leaves the note, Send and Skip", async (_, res, line) => {
    fetchDraft.mockImplementation(res);
    sheet(SHOP.placeId, true);
    rate(1);
    write("Cold tea");
    await press("Help me write it");
    await says(line);
    expect(screen.getByLabelText(NOTE)).toHaveValue("Cold tea");
    for (const name of ["Send to the shop", "Skip"])
      expect(screen.getByRole("button", { name })).toBeEnabled();
  });
});

describe("[P5-14] W8: a double tap never presses the button that takes the pressed one's place", () => {
  const tap = async (name: string, detail: 0 | 1 | 2) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }), { detail });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  };
  /** Moves the clock the sheet reads on by `ms`. */
  let wait: (ms: number) => void;
  beforeEach(() => {
    let now = 5000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    wait = (ms) => {
      now += ms;
    };
  });

  it.each(["Send to the shop", "Skip"])(
    "[P5-14] W8: Submit's second tap leaves %s alone; a tap a moment later counts",
    async (name) => {
      sheet();
      pick(1);
      await tap("Submit rating", 1); // straight after the stars: that one counts
      wait(120);
      await tap(name, 1);
      // A mouse's double-click may arrive later on a busy page, and says so itself.
      wait(400);
      await tap(name, 2);
      expect(action).not.toHaveBeenCalled();
      expect(ask()).toBeInTheDocument();
      await tap(name, 1);
      expect(screen.queryByRole("dialog", { name: ASK })).toBeNull();
      expect(action).toHaveBeenCalledTimes(name === "Skip" ? 0 : 1);
    },
  );

  it("[P5-14] W8: Skip's second tap sends nothing and opens no Google", async () => {
    sheet();
    rate(5);
    wait(1500);
    await tap("Skip", 1);
    wait(200);
    await tap("Send to the shop privately", 2);
    await tap("Post on Google", 1);
    expect(action).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
    wait(100);
    await tap("Post on Google", 1);
    expect(openTab).toHaveBeenCalledOnce();
  });

  it("[P5-14] W8: a keyboard or screen reader press (no pointer) counts at once", async () => {
    sheet();
    pick(3);
    await tap("Submit rating", 0);
    await tap("Skip", 0);
    await tap("Send to the shop privately", 0);
    expect(action).toHaveBeenCalledOnce();
  });
});

const burstAt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/motion/press", async (original) => ({
  ...(await original<object>()),
  celebrate: burstAt,
}));

describe("[P5-14] W8: after the two reviews of the rating flow", () => {
  /** A send that waits for its answer. */
  const slowSend = () => {
    let resolve: (v: unknown) => void = () => undefined;
    action.mockReturnValue(new Promise((r) => (resolve = r)));
    return (answered: unknown) =>
      act(async () => {
        resolve(answered);
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
  };
  const REFUSED = { ok: false, error: { code: "FORBIDDEN", message: "Not now." } };

  it("[P5-14] W8: Submit throws no coins, which would look like a reward for a rating", async () => {
    burstAt.mockReset();
    sheet();
    pick(5);
    await press("Submit rating");
    for (const [, , coins] of burstAt.mock.calls) expect(coins).toBe(0);
    expect(burstAt).toHaveBeenCalledOnce();
  });

  describe("while the pop-up is still leaving", () => {
    beforeEach(() => {
      Element.prototype.getAnimations = () => [
        { finished: new Promise(() => undefined) } as unknown as Animation,
      ];
    });
    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, "getAnimations");
    });

    it("[P5-14] W8: Enter again on Send, or the close button, changes nothing", async () => {
      sheet();
      rate(1);
      const again = screen.getByRole("button", { name: "Send to the shop" });
      const close = ask().querySelector<HTMLElement>('button[aria-label="Close"]');
      await send();
      expect(again).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(again);
        if (close) fireEvent.click(close);
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
      expect(close).not.toBeNull();
      expect(action).toHaveBeenCalledOnce();
      expect(message()).toHaveTextContent(HEARD);
    });

    it("[P5-14] W8: Send pressed after Skip sends nothing", async () => {
      sheet();
      rate(4);
      const late = screen.getByRole("button", { name: "Send to the shop" });
      await skip();
      await act(async () => {
        fireEvent.click(late);
        await Promise.resolve();
      });
      expect(action).not.toHaveBeenCalled();
    });
  });

  it("[P5-14] W8: stars and words are locked while a send is on its way, and open again if it fails", async () => {
    const finish = slowSend();
    sheet();
    rate(2);
    write("Cold tea");
    const chip = screen.getByRole("button", { name: "Clean" });
    await send();
    expect(chip).toBeDisabled();
    expect(screen.getByLabelText(NOTE)).toHaveAttribute("readonly");
    await skip();
    for (const star of screen.getAllByRole("radio")) expect(star).toBeDisabled();
    await finish(REFUSED);
    for (const star of screen.getAllByRole("radio")) expect(star).toBeEnabled();
    expect(actions()).toHaveTextContent("Not now.");
  });

  it("[P5-14] W8: a suggested draft that arrives during a send doesn't replace the words being sent", async () => {
    const finish = slowSend();
    let done: (r: Response) => void = () => undefined;
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (done = r)));
    sheet(SHOP.placeId, true);
    rate(3);
    write("Cold tea");
    await press("Help me write it");
    await send();
    await act(async () => {
      done(answer({ data: { draft: "Late." } }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByLabelText(NOTE)).toHaveValue("Cold tea");
    await finish(REFUSED);
    expect(screen.getByLabelText(NOTE)).not.toHaveAttribute("readonly");
    expect(screen.getByLabelText(NOTE)).toHaveValue("Cold tea");
  });

  it("[P5-14] W8: the group that takes focus after Skip has a name", async () => {
    sheet();
    rate(2);
    await skip();
    expect(screen.getByRole("group", { name: "Your choices" })).toBe(actions());
    expect(document.activeElement).toBe(actions());
  });

  it("[P5-14] W8: after a reload with a kept note, Send moves focus to the message", async () => {
    const page = sheet();
    rate(2);
    write("Half a thought");
    page.unmount();
    sheet();
    expect(ask()).toBeInTheDocument();
    await send();
    await waitFor(() => {
      expect(document.activeElement).toBe(message());
    });
  });

  it("[P5-14] W8: the pop-up's status line is there before it speaks, one line tall", async () => {
    const finish = slowSend();
    sheet();
    rate(2);
    const line = ask().querySelector('[data-testid="review-status"]');
    expect(line).toBeEmptyDOMElement();
    expect(line).toHaveClass("min-h-[1lh]");
    expect(line).not.toHaveClass("empty:hidden");
    await send();
    expect(line).toBeInTheDocument();
    expect(line).toHaveTextContent("Sending…");
    await finish(REFUSED);
    expect(line).toHaveTextContent("Not now.");
  });
});
