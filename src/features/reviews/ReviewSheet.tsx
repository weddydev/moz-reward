"use client";

import { useEffect, useRef, useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Chip, ChipGroup } from "@/components/ui/Chip";
import { Modal } from "@/components/ui/Modal";
import { RATING_CHOICES, type RatingChoice, RatingChoices } from "@/components/ui/RatingChoices";
import { StarRating } from "@/components/ui/StarRating";
import { TextArea, TextField } from "@/components/ui/TextField";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { browserQueueStorage } from "@/features/shop/request-queue";
import type { YearMonth } from "@/lib/age";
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
 * "Rate your visit", screen 6 (P3-01, PRODUCT §7, DESIGN §15). COMPLIANCE §1: every rating gets the same two choices,
 * and nothing here depends on which rating it is. Each opening is one piece of feedback (one idempotency key).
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
  const [stars, setStars] = useState(draft?.stars ?? 0);
  /**
   * fix-qa-1212 Customer 8 (human, 12 Dec): stars, chips and a note first, then one "Submit rating"; only then the
   * same two equal choices appear, for every rating (COMPLIANCE §1). A restored draft was already submitted once.
   */
  const [submitted, setSubmitted] = useState((draft?.stars ?? 0) > 0);
  const [chips, setChips] = useState<string[]>(draft?.chips ?? []);
  const [note, setNote] = useState(draft?.note ?? "");
  /** The customer's own words, while a suggested draft has their place in the note. */
  const [ownWords, setOwnWords] = useState<string | null>(draft?.ownWords ?? null);
  const [sent, setSent] = useState(false);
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
  const statusRef = useRef<HTMLParagraphElement>(null);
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

  // A sent "Send to the shop privately" disables itself, which drops keyboard focus to <body>, outside the trap: the
  // status line that says what happened takes it, as ReplyForm's heading does (P3-A QA). Focus the customer moved
  // elsewhere while it was sending stays where it is.
  useEffect(() => {
    if (!sent) return;
    const active = document.activeElement;
    if (!active || active === document.body || (active as HTMLButtonElement).disabled)
      statusRef.current?.focus({ preventScroll: true });
  }, [sent]);

  // Saved offline and then sent (or refused) by FeedbackSender while the sheet is still open: say what happened
  // instead of "will be sent" (P3-A close QA). Refused → the choice works again (nothing was stored).
  useEffect(() => {
    const onSent = (e: Event): void => {
      const { idempotencyKey, error } = (e as CustomEvent<FeedbackSentDetail>).detail;
      if (idempotencyKey !== key) return;
      setSent(error === null);
      setSignIn(false);
      setStatus(error ?? `Sent to ${shop.name}. Thank you.`);
    };
    window.addEventListener(FEEDBACK_SENT_EVENT, onSent);
    return () => {
      window.removeEventListener(FEEDBACK_SENT_EVENT, onSent);
    };
  }, [key, shop.name]);

  async function postOnGoogle(placeId: string): Promise<void> {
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

  async function sendPrivately(): Promise<void> {
    if (userId === null) {
      setVisitorAsked(true);
      setStatus(`Sign in to send this to ${shop.name} privately.`);
      return;
    }
    const uid = userId;
    if (inFlight.current) return;
    inFlight.current = true;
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
      const saved = saveForLater(uid, input);
      setSent(saved);
      setStatus(
        saved
          ? "You’re offline. Your feedback is saved and will be sent when you’re back online."
          : "You’re offline. Check your connection and try again.",
      );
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
        const saved = saveForLater(uid, input);
        setSent(saved);
        setSignIn(true);
        setStatus(
          saved
            ? `${res.error.message} Your feedback is saved and will be sent once you’re signed in.`
            : res.error.message,
        );
        return;
      }
      setSent(res.ok);
      setStatus(res.ok ? `Sent to ${shop.name}. Thank you.` : res.error.message);
    } catch {
      later();
    } finally {
      inFlight.current = false;
    }
  }

  const disabled: RatingChoice[] = [];
  if (!online) disabled.push(GOOGLE);
  if (sent) disabled.push(PRIVATE);

  const Overlay = desktop ? Modal : BottomSheet;
  return (
    <Overlay
      open={open}
      onClose={onClose}
      title={`How was ${shop.name}?`}
      className="lg:w-[860px] lg:max-w-full"
      footer={
        <div className="flex w-full flex-col gap-3" data-testid="review-actions">
          {submitted ? (
            // Mounted on Submit with the rating set, so the choices pop in once (and again per new rating).
            <RatingChoices
              rating={stars}
              choices={shop.placeId ? RATING_CHOICES : [PRIVATE]}
              disabled={disabled}
              onChoice={(choice) => {
                if (choice === PRIVATE) void sendPrivately();
                else if (shop.placeId) void postOnGoogle(shop.placeId);
              }}
            />
          ) : (
            <Button
              block
              disabled={stars === 0}
              onClick={() => {
                setSubmitted(true);
              }}
              data-testid="review-submit"
            >
              Submit rating
            </Button>
          )}
          {submitted && online && shop.placeId && !byHand && !status ? (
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
          <p
            ref={statusRef}
            role="status"
            tabIndex={-1}
            className="text-small text-ink-2 text-center shadow-none! outline-none! empty:hidden"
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
            {signIn ? (
              <>
                {" "}
                <SignInAgain base="/sign-in" testId="review-sign-in" />
              </>
            ) : null}
          </p>
          {shop.placeId && !online ? (
            <p className="text-small text-ink-2 text-center">
              You need a connection to post on Google.
            </p>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-8">
        <div className="flex flex-col gap-6">
          <StarRating value={stars} onChange={setStars} choices={false} />
          <div className="flex flex-col gap-3">
            <h3 className="text-body font-semibold">What stood out?</h3>
            <ChipGroup label="What stood out?">
              {chipList.map(({ id, label }) => (
                <Chip
                  key={id}
                  selected={chips.includes(id)}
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
        </div>
        <div className="flex flex-col gap-3">
          <TextArea
            label="Add a note (optional)"
            dir="auto"
            value={note}
            maxLength={NOTE_MAX}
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
              <a href={visitorSignIn} className="hit-44 font-semibold underline underline-offset-4">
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
  );
}
