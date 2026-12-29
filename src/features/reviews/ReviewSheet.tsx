"use client";

import { Clock, HeartHandshake } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Chip, ChipGroup } from "@/components/ui/Chip";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { RATING_CHOICES, type RatingChoice, RatingChoices } from "@/components/ui/RatingChoices";
import { StarRating } from "@/components/ui/StarRating";
import { TextArea, TextField } from "@/components/ui/TextField";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { browserQueueStorage } from "@/features/shop/request-queue";
import type { YearMonth } from "@/lib/age";
import { cx } from "@/lib/cx";
import {
  type FeedbackChip,
  googleReviewUrl,
  googleSteps,
  NOTE_MAX,
  reviewText,
} from "@/lib/feedback";
import { newId } from "@/lib/id";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { useOnline } from "@/lib/use-online";
import { sendFeedbackAction } from "./actions";
import {
  FEEDBACK_QUEUED_EVENT,
  FEEDBACK_SENT_EVENT,
  type FeedbackInput,
  type FeedbackSentDetail,
  readFeedbackQueue,
  writeFeedbackQueue,
} from "./feedback-queue";
import { clearReviewDraft, readReviewDraft, writeReviewDraft } from "./review-draft";
import { ReviewHelp } from "./ReviewHelp";
import { ReviewHelpAge } from "./ReviewHelpAge";

const [GOOGLE, PRIVATE] = RATING_CHOICES;
/** The pop-up's two buttons, equal in size and look. */
const ASK_CHOICES = ["Send to the shop", "Skip"] as const;
const [SEND] = ASK_CHOICES;

/**
 * Where the sheet is (P5-14 W8, `docs/plans/rating-flow.md`): the stars, the pop-up over them, then what Send or Skip
 * brings. No step, and nothing in one, depends on which rating it is (COMPLIANCE §1).
 */
type Step = "stars" | "ask" | "sent" | "choices";

/** A second tap this soon after a step changed was meant for the button that was there before. */
const DOUBLE_TAP_MS = 300;
/** How late a busy page may deliver a double-click's second click, which says so itself (`detail` 2). */
const LATE_DOUBLE_CLICK_MS = 1000;

export type ReviewShop = { id: string; name: string; placeId: string | null };

/** Starts the copy inside the tap (browsers refuse it later). */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function saveForLater(userId: string, input: FeedbackInput): boolean {
  const storage = browserQueueStorage();
  const now = new Date();
  // Another account's leftovers and notes past their week go with this write (P3-14 security review).
  const saved = writeFeedbackQueue(
    storage,
    [...readFeedbackQueue(storage, userId, now), { userId, at: now.toISOString(), input }],
    now,
  );
  if (saved) window.dispatchEvent(new Event(FEEDBACK_QUEUED_EVENT));
  return saved;
}

/**
 * "Rate your visit", screen 6 (P3-01, P5-14 W8, PRODUCT §7, DESIGN §15): the stars, then a pop-up asking what the shop
 * could do better, then "We heard you" with Post on Google, or after Skip both choices. COMPLIANCE §1: every rating
 * gets the same steps, words and buttons. Each opening is one piece of feedback (one idempotency key).
 */
export default function ReviewSheet({
  shop,
  chipList,
  userId,
  aiHelp,
  askAge = null,
  onAgeRefused,
  receiptId,
  open,
  onClose,
  visitorSignIn = null,
}: {
  shop: ReviewShop;
  /** The active chips of the `review_chips` setting (P4-09), from the server page: the same for every rating. */
  chipList: readonly FeedbackChip[];
  /** null: a signed-out visitor (fix-qa-1212 Visitor 1): stars, chips, a note and Post on Google, nothing stored. */
  userId: string | null;
  /** Review help is on and the customer is 18+ (P3-02). */
  aiHelp: boolean;
  /** Review help is on and only the member's 18+ answer is missing: this month in London, for the question. */
  askAge?: YearMonth | null;
  /** They answered under 18 here: the next opening doesn't ask. */
  onAgeRefused?: (() => void) | undefined;
  /** The receipt it was opened from. */
  receiptId: string | null;
  open: boolean;
  onClose: () => void;
  /**
   * A visitor's way to sign in (back to the shop page with the sheet open): "Send to the shop privately" and review
   * help need an account, for every rating alike (DECISIONS 12 Dec, fix-qa-1212).
   */
  visitorSignIn?: string | null;
}): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const online = useOnline();
  // A refresh with `?rate=1` brings the half-written review back, with its key, so a send that was in flight when the
  // page went can't arrive twice (P3-14, FOLLOWUPS #184). The server render has no storage, and draws nothing of the
  // sheet before hydration (Overlay), so the two can't disagree.
  const [draft] = useState(() =>
    userId === null
      ? null
      : readReviewDraft(browserQueueStorage(), { userId, shopId: shop.id, receiptId }, new Date()),
  );
  const [key] = useState(() => draft?.key ?? newId());
  const inFlight = useRef(false);
  /** `inFlight` for the screen: the stars and the words stay as they were sent, so no edit is lost. */
  const [sending, setSending] = useState(false);
  const [stars, setStars] = useState(draft?.stars ?? 0);
  /** A kept draft that has words was written in the pop-up: it opens there again. */
  const [step, setStepShown] = useState<Step>(() =>
    draft === null || draft.stars === 0 || (draft.chips.length === 0 && draft.note.trim() === "")
      ? "stars"
      : "ask",
  );
  /** The step right now: the pop-up's buttons can still be pressed while it leaves, and then count for nothing. */
  const stepNow = useRef(step);
  const setStep = useCallback((to: Step): void => {
    stepNow.current = to;
    setStepShown(to);
  }, []);
  const [chips, setChips] = useState<string[]>(draft?.chips ?? []);
  const [note, setNote] = useState(draft?.note ?? "");
  /** The customer's own words, while a suggested draft has their place in the note. */
  const [ownWords, setOwnWords] = useState<string | null>(draft?.ownWords ?? null);
  /** Sent, but only as far as this phone (offline, or the session ended): what the customer is told meanwhile. */
  const [waiting, setWaiting] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  /** The session ended mid-send: the status line carries a Sign in link (P3-14, P3-A close QA). */
  const [signIn, setSignIn] = useState(false);
  /** What the customer finishes by hand: words the phone wouldn't copy, a page it wouldn't open. */
  const [byHand, setByHand] = useState<{ text: string | null } | null>(null);
  /** A visitor pressed "Send to the shop privately": the status line asks them to sign in. */
  const [visitorAsked, setVisitorAsked] = useState(false);
  /** They confirmed 18+ in this sheet: the help shows at once, before the page behind refreshes. */
  const [adultNow, setAdultNow] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);
  /** The button just pressed is gone (age question, then the help): focus stays in the sheet, on the group around it. */
  const focusHelp = (): void => {
    helpRef.current?.focus({ preventScroll: true });
  };
  const messageRef = useRef<HTMLParagraphElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const sent = step === "sent";
  /**
   * Each step's buttons stand where the last one's were, so a double tap on Submit would press Send or Skip, and one
   * on Skip would send or open Google (P5-14 W8). A keyboard's or screen reader's press (`detail` 0) always counts.
   */
  const steppedAt = useRef(-Infinity);
  useLayoutEffect(() => {
    // Not the stars: Submit is off until one is picked, and then a quick press on it is meant.
    if (step !== "stars") steppedAt.current = performance.now();
  }, [step]);
  const dropSecondTap = (e: MouseEvent): void => {
    const since = performance.now() - steppedAt.current;
    if ((e.detail > 0 && since < DOUBLE_TAP_MS) || (e.detail > 1 && since < LATE_DOUBLE_CLICK_MS)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  // Kept while the sheet is open and unsent; closing it (Back too) or sending it lets the draft go.
  useEffect(() => {
    const storage = browserQueueStorage();
    if (userId === null) return; // a visitor's rating is never stored on the device
    if (!open || sent) clearReviewDraft(storage);
    else
      writeReviewDraft(storage, {
        userId,
        shopId: shop.id,
        receiptId,
        at: new Date().toISOString(),
        key,
        stars,
        chips,
        note,
        ownWords,
      });
  }, [open, sent, userId, shop.id, receiptId, key, stars, chips, note, ownWords]);

  // The button just pressed is gone with its step, which drops keyboard focus to <body>, outside the trap: what came
  // next takes it (P3-A QA). Focus the customer moved elsewhere while it was sending stays where it is, and focus still
  // in the closing pop-up is the pop-up's to hand over (`fallbackFocus`).
  useEffect(() => {
    if (step !== "sent" && step !== "choices") return;
    const active = document.activeElement;
    if (!active || active === document.body || (active as HTMLButtonElement).disabled)
      (step === "sent" ? messageRef : actionsRef).current?.focus({ preventScroll: true });
  }, [step]);

  // Saved offline and then sent (or refused) by FeedbackSender while the sheet is still open: say what happened
  // instead of "will be sent" (P3-A close QA). Refused → both choices are back, with the reason (nothing was stored).
  useEffect(() => {
    const onSent = (e: Event): void => {
      const { idempotencyKey, error } = (e as CustomEvent<FeedbackSentDetail>).detail;
      if (idempotencyKey !== key) return;
      setWaiting(null);
      setSignIn(false);
      setStatus(error ?? "");
      setStep(error === null ? "sent" : "choices");
    };
    window.addEventListener(FEEDBACK_SENT_EVENT, onSent);
    return () => {
      window.removeEventListener(FEEDBACK_SENT_EVENT, onSent);
    };
  }, [key, setStep]);

  /** Out of the pop-up without sending: its message goes, unless a send is still on its way. */
  function leaveAsk(to: Step): void {
    if (stepNow.current !== "ask") return;
    if (!inFlight.current) setStatus("");
    setVisitorAsked(false);
    setSignIn(false);
    setStep(to);
  }

  /** `message`: null once the shop has it, else what the customer is told while it waits on this phone. */
  function showSent(message: string | null, signedOut = false): void {
    setWaiting(message);
    setSignIn(signedOut);
    setStatus("");
    setStep("sent");
  }

  async function postOnGoogle(placeId: string): Promise<void> {
    setVisitorAsked(false);
    const text = reviewText(chipList, note, chips);
    const copied = text === "" || (await copy(text));
    if (!copied) {
      setByHand({ text });
      setStatus(googleSteps(stars, "copy-yourself"));
      return;
    }
    const tab = window.open(googleReviewUrl(placeId), "_blank");
    if (tab) tab.opener = null;
    setByHand(tab ? null : { text: null });
    setStatus(googleSteps(stars, text ? "copied" : "none"));
  }

  /** Send in the pop-up, or "Send to the shop privately" after Skip. One that fails stays where it was pressed. */
  async function sendToShop(): Promise<void> {
    if (userId === null) {
      setVisitorAsked(true);
      setStatus(`Sign in to send this to ${shop.name} privately.`);
      return;
    }
    const uid = userId;
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    const input: FeedbackInput = {
      shopId: shop.id,
      stars,
      chips,
      note,
      aiUsed: ownWords !== null && note.trim() !== "",
      receiptId,
      idempotencyKey: key,
    };
    const later = (): void => {
      if (saveForLater(uid, input))
        showSent(
          "You’re offline. Your feedback is saved and will be sent when you’re back online.",
        );
      else setStatus("You’re offline. Check your connection and try again.");
    };
    try {
      if (!navigator.onLine) {
        later();
        return;
      }
      setStatus("Sending…");
      const res = await sendFeedbackAction(input);
      if (!res.ok && res.error.code === "UNAUTHENTICATED") {
        // Kept with its key for the same account: the customer layout's FeedbackSender sends it once signed in.
        if (saveForLater(uid, input))
          showSent(
            `${res.error.message} Your feedback is saved and will be sent once you’re signed in.`,
            true,
          );
        else {
          setSignIn(true);
          setStatus(res.error.message);
        }
        return;
      }
      if (res.ok) showSent(null);
      else setStatus(res.error.message);
    } catch {
      later();
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const choices: RatingChoice[] = [];
  if (shop.placeId) choices.push(GOOGLE);
  if (!sent) choices.push(PRIVATE);

  const statusLine = (
    <p
      role="status"
      // In the pop-up its line is always there: "Sending…" is announced and moves no button.
      className={cx(
        "text-small text-ink-2 text-center",
        step === "ask" ? "min-h-[1lh]" : "empty:hidden",
      )}
      data-testid="review-status"
    >
      {status}
      {visitorAsked && visitorSignIn ? (
        <>
          {" "}
          <a
            href={visitorSignIn}
            className="hit-44 font-semibold underline underline-offset-4"
            data-testid="review-visitor-sign-in"
          >
            Sign in
          </a>
        </>
      ) : null}
      {signIn && !sent ? (
        <>
          {" "}
          <SignInAgain base="/sign-in" testId="review-sign-in" />
        </>
      ) : null}
    </p>
  );

  let title = `How was ${shop.name}?`;
  if (sent) title = waiting === null ? "We heard you" : "Your feedback is saved";

  const Overlay = desktop ? Modal : BottomSheet;
  return (
    <>
      <Overlay
        open={open}
        onClose={onClose}
        title={title}
        // Sent, and no Google page to post on: nothing left to press.
        footer={
          choices.length === 0 ? undefined : (
            <div
              ref={actionsRef}
              tabIndex={-1}
              // Focus lands here after Skip.
              role="group"
              aria-label="Your choices"
              onClickCapture={dropSecondTap}
              className="flex w-full flex-col gap-3 shadow-none! outline-none!"
              data-testid="review-actions"
            >
              {step === "sent" || step === "choices" ? (
                // Mounted with the rating set, so the choices pop in once (and again per new rating).
                <RatingChoices
                  rating={stars}
                  choices={choices}
                  disabled={online ? [] : [GOOGLE]}
                  onChoice={(choice) => {
                    if (choice === PRIVATE) void sendToShop();
                    else if (shop.placeId) void postOnGoogle(shop.placeId);
                  }}
                />
              ) : (
                <Button
                  block
                  // Sparks, no coins: a rating must not look like it earns a reward (COMPLIANCE §1).
                  celebrate={{ coins: 0 }}
                  disabled={stars === 0}
                  onClick={() => {
                    setStep("ask");
                  }}
                  data-testid="review-submit"
                >
                  Submit rating
                </Button>
              )}
              {(step === "sent" || step === "choices") &&
              online &&
              shop.placeId &&
              !byHand &&
              !status ? (
                <p
                  className="text-small text-ink-2 text-center text-balance"
                  data-testid="review-google-hint"
                >
                  {reviewText(chipList, note, chips) === ""
                    ? "Google opens in a new tab. Press Post there."
                    : "Google opens in a new tab. Paste your words, then press Post."}
                </p>
              ) : null}
              {byHand && shop.placeId ? (
                <div className="flex flex-col gap-2" data-testid="review-by-hand">
                  {byHand.text ? (
                    <TextField
                      label="Your review"
                      value={byHand.text}
                      readOnly
                      onFocus={(e) => {
                        e.currentTarget.select();
                      }}
                    />
                  ) : null}
                  <a
                    href={googleReviewUrl(shop.placeId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-small hit-44 self-center font-semibold underline underline-offset-2"
                  >
                    Open Google
                  </a>
                </div>
              ) : null}
              {step === "ask" ? null : statusLine}
              {shop.placeId && !online ? (
                <p className="text-small text-ink-2 text-center">
                  You need a connection to post on Google.
                </p>
              ) : null}
            </div>
          )
        }
      >
        {sent ? (
          <div className="flex flex-col items-center gap-4 py-6 text-center">
            <span
              aria-hidden="true"
              className="text-gold-deep"
              style={{ animation: "m-pop 0.5s var(--spring) both" }}
            >
              <Icon
                icon={waiting === null ? HeartHandshake : Clock}
                size={32}
                className="size-18"
              />
            </span>
            <p
              ref={messageRef}
              role="status"
              tabIndex={-1}
              className="text-body text-balance shadow-none! outline-none!"
              data-testid="review-message"
            >
              {waiting ??
                `Your feedback is with ${shop.name} now. Thank you for helping them improve.`}
              {signIn ? (
                <>
                  {" "}
                  <SignInAgain base="/sign-in" testId="review-sign-in" />
                </>
              ) : null}
            </p>
          </div>
        ) : (
          <StarRating value={stars} onChange={setStars} choices={false} disabled={sending} />
        )}
      </Overlay>
      <Overlay
        open={open && step === "ask"}
        onClose={() => {
          leaveAsk("stars");
        }}
        title={`What could ${shop.name} do better?`}
        // Submit, which opened it, is gone after Send or Skip.
        fallbackFocus={() => messageRef.current ?? actionsRef.current}
        footer={
          <div
            className="flex w-full flex-col gap-3"
            onClickCapture={dropSecondTap}
            data-testid="review-ask-actions"
          >
            <RatingChoices
              rating={stars}
              choices={ASK_CHOICES}
              onChoice={(choice) => {
                if (stepNow.current !== "ask") return;
                if (choice === SEND) void sendToShop();
                else leaveAsk("choices");
              }}
            />
            {step === "ask" ? (
              statusLine
            ) : (
              // Leaving: its place stays, so the buttons don't drop on the way out.
              <p aria-hidden="true" className="text-small min-h-[1lh]" />
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            <h3 className="text-body font-semibold">What stood out?</h3>
            <ChipGroup label="What stood out?">
              {chipList.map(({ id, label }) => (
                <Chip
                  key={id}
                  selected={chips.includes(id)}
                  disabled={sending}
                  onToggle={() => {
                    setChips((now) =>
                      now.includes(id) ? now.filter((c) => c !== id) : [...now, id],
                    );
                  }}
                >
                  {label}
                </Chip>
              ))}
            </ChipGroup>
          </div>
          <div className="flex flex-col gap-3">
            <TextArea
              label="Add a note (optional)"
              dir="auto"
              value={note}
              maxLength={NOTE_MAX}
              readOnly={sending}
              hint={`${String(note.length)}/${String(NOTE_MAX)}`}
              onChange={(e) => {
                // The draft was cleared: what is typed now is the customer's own.
                if (!note.trim()) setOwnWords(null);
                setNote(e.target.value);
              }}
            />
            {userId === null && visitorSignIn ? (
              <p className="text-small text-ink-2" data-testid="review-visitor-help">
                Want help writing it?{" "}
                <a
                  href={visitorSignIn}
                  className="hit-44 font-semibold underline underline-offset-4"
                >
                  Sign in
                </a>{" "}
                to use review help.
              </p>
            ) : null}
            {/* Review help is for signed-in members confirmed 18+ (P3-02): a visitor's age can't be known. */}
            {userId !== null && (aiHelp || askAge) ? (
              <div
                ref={helpRef}
                tabIndex={-1}
                role="group"
                aria-label="Writing help"
                className="shadow-none! outline-none!"
              >
                {askAge && !aiHelp && !adultNow ? (
                  <ReviewHelpAge
                    today={askAge}
                    keepFocus={focusHelp}
                    onRefused={onAgeRefused}
                    onConfirmed={() => {
                      setAdultNow(true);
                      focusHelp();
                    }}
                  />
                ) : null}
                {aiHelp || adultNow ? (
                  <ReviewHelp
                    review={{ shopId: shop.id, stars, chips, note }}
                    drafted={ownWords !== null}
                    locked={sending}
                    onDraft={(draft) => {
                      setOwnWords(note);
                      setNote(draft);
                    }}
                    onUndo={() => {
                      setNote(ownWords ?? "");
                      setOwnWords(null);
                    }}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </Overlay>
    </>
  );
}
