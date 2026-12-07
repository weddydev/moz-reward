"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { primaryButtonClass, secondaryButtonClass } from "@/features/auth/AuthCard";
import { useHydrated } from "@/lib/use-hydrated";
import { WEEKLY_UNSUBSCRIBE_COPY as COPY } from "@/lib/weekly-unsubscribe";
import { weeklyUnsubscribeAction } from "./actions";

type State = "idle" | "pending" | "done" | "invalid" | "limited" | "unavailable";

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
 * `no-referrer` (KI-310), so a `<noscript>` line points to Settings.
 */
export function WeeklyUnsubscribeForm({ token }: { token: string }): React.JSX.Element {
  const hydrated = useHydrated();
  const [state, setState] = useState<State>("idle");
  const sent = useRef(false);
  const message = MESSAGE[state];

  if (state === "done" || state === "invalid") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-body" role="status" data-testid="unsubscribe-result" data-result={state}>
          {message}
        </p>
        <Link href="/dashboard/settings" className={secondaryButtonClass}>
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
