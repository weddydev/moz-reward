"use client";

import { ChevronLeft, ShieldAlert } from "lucide-react";
import { useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { TextArea } from "@/components/ui/TextField";
import { callAction } from "@/features/offers/call-action";
import { APPEAL_TEXT_MAX } from "@/lib/moderation/policy";
import { appealAction } from "./actions";
import { APPEAL_STATE_TEXT, appealView, type OwnActionView } from "./view";

const EMPTY = "Tell us why the decision should change.";
const TOO_LONG = `Keep it to ${APPEAL_TEXT_MAX.toLocaleString("en-GB")} characters.`;

/**
 * The seller's view of a decision against them (P4-04 plan §4.3, D4, D5): what happened, when, the reason they were
 * given (never who decided or who reported), and the appeal: one per decision, within 30 days, read by a moderator who
 * wasn't part of it. The outcome arrives in the inbox.
 */
export function AppealPage({
  action,
  listingTitle,
  marketOn,
  now,
  notice = null,
}: {
  action: OwnActionView;
  /** The removed or warned listing's title, while the seller can still read it. */
  listingTitle: string | null;
  /** The Market is on: back to My listings; off (the page stays open for appeals), back to Notifications. */
  marketOn: boolean;
  now: number;
  /** DR-02 (T-24): the server's demo draft-rules notice, while the Market is on. */
  notice?: React.ReactNode;
}): React.JSX.Element {
  const view = appealView(action, now);
  const [sent, setSent] = useState(false);
  const state = sent ? "open" : view.state;
  return (
    <div
      data-page="market-appeal"
      className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-4 pt-4 pb-8 md:px-8 lg:pt-8"
    >
      <TransitionLink
        href={marketOn ? "/market/mine" : "/notifications"}
        direction="back"
        prefetch={false}
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> {marketOn ? "My listings" : "Notifications"}
      </TransitionLink>
      {notice}
      <header className="flex flex-col gap-1">
        <h1 className="text-h1">{view.title}</h1>
        <p className="text-body text-ink-2">{view.on}</p>
      </header>
      <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="appeal-decision">
        <Icon icon={ShieldAlert} size={32} className="text-gold-deep" />
        <p className="text-body">{view.what}</p>
        {listingTitle ? (
          <p className="text-body [overflow-wrap:anywhere]" dir="auto">
            <span className="text-ink-2">Listing: </span>
            <span className="font-semibold">{listingTitle}</span>
          </p>
        ) : null}
        {view.reason ? (
          <div className="flex flex-col gap-1">
            <h2 className="text-small text-ink-2 font-sans font-semibold">Reason</h2>
            <p
              className="text-body [overflow-wrap:anywhere] whitespace-pre-wrap"
              dir="auto"
              data-testid="appeal-reason"
            >
              {view.reason}
            </p>
          </div>
        ) : null}
      </Card>
      <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="appeal-card">
        <h2 className="text-h3">Appeal</h2>
        {state === "can_appeal" ? (
          <AppealForm
            actionId={action.actionId}
            until={view.until}
            onSent={() => {
              setSent(true);
            }}
          />
        ) : (
          <>
            <p className="text-body" role={sent ? "status" : undefined} data-testid="appeal-state">
              {APPEAL_STATE_TEXT[state]}
            </p>
            {view.refusal ? (
              // The moderator's reason for refusing, as the refuse dialog promises (P4-A close QA Q1).
              <p
                className="text-body [overflow-wrap:anywhere] whitespace-pre-wrap"
                dir="auto"
                data-testid="appeal-refusal"
              >
                <span className="text-ink-2">Why: </span>
                {view.refusal}
              </p>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

function AppealForm({
  actionId,
  until,
  onSent,
}: {
  actionId: string;
  until: string;
  onSent: () => void;
}): React.JSX.Element {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [tries, setTries] = useState(0);
  const inFlight = useRef(false);
  const length = Array.from(text).length;

  async function submit(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    const trimmed = text.trim();
    const problem =
      trimmed === "" ? EMPTY : Array.from(trimmed).length > APPEAL_TEXT_MAX ? TOO_LONG : null;
    setError(problem);
    if (problem) {
      setTries((n) => n + 1);
      return;
    }
    inFlight.current = true;
    setPending(true);
    const res = await callAction(() => appealAction({ actionId, text: trimmed }));
    inFlight.current = false;
    setPending(false);
    // The page shows the open appeal from here; no `router.refresh()`: a refresh cut short by leaving the page logs
    // an RSC error in WebKit (KI-107), and every page that shows the appeal reads it fresh when opened.
    if (res.ok) {
      onSent();
      return;
    }
    const field = res.error.fieldErrors?.text?.[0];
    if (field) {
      setError(field);
      setTries((n) => n + 1);
    } else setFormError(res.error.message);
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => void submit(e)}
      aria-busy={pending}
      data-testid="appeal-form"
    >
      <p className="text-body text-ink-2">
        You can appeal once, until {until}. A moderator who wasn&apos;t part of this decision will
        look at it again.
      </p>
      <TextArea
        label="Your appeal"
        dir="auto"
        rows={5}
        value={text}
        maxLength={APPEAL_TEXT_MAX}
        hint={`${String(length)}/${APPEAL_TEXT_MAX.toLocaleString("en-GB")}`}
        error={error ?? undefined}
        errorKey={tries}
        onChange={(e) => {
          setText(e.target.value);
        }}
        data-testid="appeal-text"
      />
      {formError ? (
        <p role="alert" className="text-small text-danger" data-testid="appeal-error">
          {formError}
        </p>
      ) : null}
      <Button
        type="submit"
        celebrate={false}
        loading={pending}
        className="self-start"
        data-testid="appeal-send"
      >
        Send appeal
      </Button>
    </form>
  );
}
