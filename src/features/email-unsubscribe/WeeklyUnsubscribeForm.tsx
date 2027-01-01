"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { ownDocumentClick } from "@/components/motion/own-document";
import { primaryButtonClass, secondaryButtonClass } from "@/features/auth/AuthCard";
import { useHydrated } from "@/lib/use-hydrated";
import { WEEKLY_UNSUBSCRIBE_COPY as COPY } from "@/lib/weekly-unsubscribe";
import { weeklyUnsubscribeAction } from "./actions";

type State = "idle" | "pending" | "done" | "stopped" | "invalid" | "limited" | "unavailable";

const MESSAGE: Partial<Record<State, string>> = {
  done: COPY.done,
  invalid: COPY.invalid,
  limited: COPY.limited,
  unavailable: COPY.unavailable,
};

/**
 * The button on `/email/weekly-unsubscribe` (plan weekly-unsubscribe §6). Opening the link changes nothing (mail
 * scanners fetch links); the weekly email stops only when the person presses the button. A second press is ignored
 * while one is on its way. The button is disabled until React owns the page: before that a press would be a native
 * form GET that drops `?token=` (security review LOW 1), and without JavaScript it can't work at all under
 * `no-referrer` (KI-310), so a `<noscript>` line points to Settings. The intro question lives here, not in the card's
 * subtitle, so the Done and invalid answers replace it (P3-D close D4).
 */
export function WeeklyUnsubscribeForm({
  token,
  intro,
  alreadyStopped = null,
}: {
  token: string;
  /** Set when the email is already off (a reload after Done, or Settings): the answer shows, no button (QA Q6). */
  alreadyStopped?: string | null;
  /** The question above the button; hidden once the answer replaces the form (P3-D close D4). */
  intro: string;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const [state, setState] = useState<State>(alreadyStopped === null ? "idle" : "stopped");
  const sent = useRef(false);
  const message = state === "stopped" ? alreadyStopped : MESSAGE[state];

  if (state === "done" || state === "stopped" || state === "invalid") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-body" role="status" data-testid="unsubscribe-result" data-result={state}>
          {message}
        </p>
        <Link
          href="/dashboard/settings"
          className={secondaryButtonClass}
          onClick={(e) => {
            ownDocumentClick(e);
          }}
        >
          Open Settings
        </Link>
      </div>
    );
  }
  return (
    <form
      className="grid gap-4"
      data-testid="unsubscribe-form"
      data-ready={hydrated ? "" : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (sent.current) return;
        sent.current = true;
        setState("pending");
        void weeklyUnsubscribeAction({ token })
          .then((r) => {
            if (r.ok) {
              setState("done");
              return;
            }
            sent.current = false;
            const code = r.error.code;
            setState(
              code === "RATE_LIMITED"
                ? "limited"
                : code === "UNAVAILABLE"
                  ? "unavailable"
                  : "invalid",
            );
          })
          .catch(() => {
            sent.current = false;
            setState("unavailable");
          });
      }}
    >
      <p className="text-ink-2" data-testid="unsubscribe-intro">
        {intro}
      </p>
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!hydrated || state === "pending"}
      >
        {state === "pending" ? COPY.pending : COPY.submit}
      </button>
      <noscript>
        <p className="text-body text-ink-2">{COPY.noScript}</p>
      </noscript>
      {message ? (
        <p className="text-body text-ink-2" role="alert" data-testid="unsubscribe-error">
          {message}
        </p>
      ) : null}
    </form>
  );
}
