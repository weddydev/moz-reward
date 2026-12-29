"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { NO_DRAFT } from "@/lib/feedback";

type Review = { shopId: string; stars: number; chips: readonly string[]; note: string };

/** A route, not an action: "Send to the shop privately" must not wait for it (see the route). */
async function askForDraft(
  body: string,
): Promise<{ draft: string } | { problem: string; limited: boolean }> {
  try {
    const res = await fetch("/api/me/review-help", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      credentials: "same-origin",
      cache: "no-store",
    });
    const answer = (await res.json()) as {
      data?: { draft: string };
      error?: { message: string };
    };
    // 429: this customer's drafts for today are used up (takeDailyDraft); asking again only repeats the answer.
    return (
      answer.data ?? { problem: answer.error?.message ?? NO_DRAFT, limited: res.status === 429 }
    );
  } catch {
    return { problem: NO_DRAFT, limited: false };
  }
}

/**
 * "Help me write it" under the note (P3-02, PRODUCT §7). COMPLIANCE §1: the same for every rating. The draft replaces
 * the note, and the same button then brings the customer's own words back.
 */
export function ReviewHelp({
  review,
  drafted,
  locked = false,
  onDraft,
  onUndo,
}: {
  review: Review;
  /** A draft took the note's place. */
  drafted: boolean;
  /** The words are being sent: none change, and a draft that arrives meanwhile is dropped. */
  locked?: boolean;
  onDraft: (draft: string) => void;
  onUndo: () => void;
}): React.JSX.Element {
  const [writing, setWriting] = useState(false);
  const [status, setStatus] = useState("");
  const [limited, setLimited] = useState(false);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const body = JSON.stringify(review);
  const latest = useRef(body);
  useEffect(() => {
    latest.current = locked ? "" : body;
    // Gone (the sheet turned into the modal): a draft still on its way is dropped.
    return () => {
      latest.current = "";
    };
  }, [body, locked]);

  async function help(): Promise<boolean> {
    setWriting(true);
    setStatus("Writing a draft…");
    const answer = await askForDraft(body);
    setWriting(false);
    if ("problem" in answer) {
      setStatus(answer.problem);
      if (answer.limited) {
        setLimited(true);
        // At 320 px the line sits under the fold beneath the button: bring it into view (P3-A close QA).
        requestAnimationFrame(() => statusLine.current?.scrollIntoView({ block: "nearest" }));
      }
      return false;
    }
    if (latest.current !== body) {
      setStatus(latest.current === "" ? "" : "You changed your review, so we left it as it is.");
      return false;
    }
    onDraft(answer.draft);
    setStatus("The draft is in your note.");
    return true;
  }

  return (
    <div className="flex flex-col gap-2" data-testid="review-help">
      <Button
        variant="orbit"
        size={46}
        block
        loading={writing}
        // Sparks, no coins: help with a review must not look like a reward for one.
        celebrate={drafted ? false : { coins: 0 }}
        disabled={
          locked ||
          (!drafted &&
            (limited || review.stars === 0 || (review.chips.length === 0 && !review.note.trim())))
        }
        onClick={() => {
          if (!drafted) return help();
          onUndo();
          setStatus("Your own words are back.");
          return true;
        }}
      >
        {drafted ? (
          "Undo the draft"
        ) : (
          <>
            Help me write it <span aria-hidden="true">✦</span>
          </>
        )}
      </Button>
      <p ref={statusLine} role="status" className="text-small text-ink-2 empty:hidden">
        {status}
      </p>
      {drafted ? (
        // Stays while the draft is in the note, whichever layout shows it (P3-02b).
        <p className="text-small text-ink font-semibold" data-testid="review-help-mark">
          Suggested wording, edit it to make it yours.
        </p>
      ) : null}
      <p className="text-small text-ink-2">
        The draft is suggested from your stars, what you picked and your note. Nothing leaves Moz
        Rewards.
      </p>
    </div>
  );
}
