"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { Turnstile } from "@/components/security/Turnstile";
import { TextField } from "@/components/ui/TextField";
import {
  PASSWORD_RESET_MESSAGES,
  PASSWORD_RESET_MINUTES,
  PASSWORD_RESET_TURNSTILE_ACTION,
} from "@/lib/password-reset";
import { formValue, useHydrated } from "@/lib/use-hydrated";
import { noticeClass, primaryButtonClass, secondaryButtonClass } from "./AuthCard";
import { thrownErrorMessage } from "./network";
import { requestPasswordResetAction } from "./password-reset-actions";
import { PreparingHint } from "./PreparingHint";

/** Pragmatic shape check; the server validates again. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const textLink = "text-gold-deep font-semibold underline-offset-4 hover:underline";

type Problem = { on: "email" | "form"; text: string };

/**
 * "Forgotten your password?" for shop teams (P5-14, docs/plans/fu-A-pwreset.md). The answer is the same for every
 * address, so it never says whether one is known, nor repeats it.
 */
export function ForgotPasswordForm(): React.JSX.Element {
  const hydrated = useHydrated();
  const preparingId = useId();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [asked, setAsked] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  // Synchronous: a fast double submit would otherwise ask twice.
  const inFlight = useRef(false);
  const token = useRef("");
  // A security check's token works once: a new widget after every attempt.
  const [challenge, setChallenge] = useState(0);

  function refuse(text: string): void {
    setProblem({ on: "email", text });
    field.current?.focus();
  }

  async function ask(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current) return;
    const value = formValue(e.currentTarget, "email");
    setAsked((n) => n + 1);
    if (!value) {
      refuse("Please enter your email address.");
      return;
    }
    if (!EMAIL.test(value)) {
      refuse("Enter a valid email address, like name@example.com.");
      return;
    }
    if (!token.current) {
      setProblem({ on: "form", text: PASSWORD_RESET_MESSAGES.securityCheck });
      return;
    }
    inFlight.current = true;
    setEmail(value);
    setProblem(null);
    setState("sending");
    try {
      const res = await requestPasswordResetAction({ email: value, turnstileToken: token.current });
      if (res.ok) {
        setState("sent");
        return;
      }
      setState("idle");
      const onEmail = res.error.fieldErrors?.["email"]?.[0];
      if (onEmail) refuse(onEmail);
      else setProblem({ on: "form", text: res.error.message });
    } catch (err) {
      setState("idle");
      setProblem({ on: "form", text: thrownErrorMessage(err) });
    } finally {
      inFlight.current = false;
      token.current = "";
      setChallenge((n) => n + 1);
    }
  }

  if (state === "sent") {
    return (
      <>
        {/* Focused as it mounts, like the join form's answer: the button that had the focus is gone. */}
        <div
          ref={(el) => {
            el?.focus();
          }}
          tabIndex={-1}
          role="status"
          className={`${noticeClass} flex flex-col gap-2 outline-none`}
          data-testid="password-link-sent"
        >
          <p className="font-semibold">Check your email</p>
          <p className="text-ink-2">
            If that address belongs to a shop team account, an email is on its way. The link works
            once, for {PASSWORD_RESET_MINUTES} minutes. Nothing after 5 minutes? Ask again.
          </p>
          <p className="text-ink-2">
            You&apos;ll also need your authenticator app or a backup code to sign in. Lost those
            too? Change your password first, then contact us: we can reset two-step 3 days later.
          </p>
        </div>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => {
            setState("idle");
          }}
        >
          Ask again
        </button>
        <BackToSignIn />
      </>
    );
  }

  return (
    <>
      <p className="text-ink-2">
        Enter the email you sign in with. If it belongs to a shop team account, we&apos;ll email you
        a link to choose a new password.
      </p>
      <form
        method="post"
        onSubmit={(e) => void ask(e)}
        className="flex flex-col gap-3"
        noValidate
        data-testid="forgot-password-form"
      >
        <TextField
          ref={field}
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="username"
          required
          name="email"
          maxLength={254}
          defaultValue={email}
          autoFocus={asked > 0} // back from "Ask again", never on the page's own load
          error={problem?.on === "email" ? problem.text : undefined}
          errorKey={asked}
        />
        <Turnstile
          key={challenge}
          action={PASSWORD_RESET_TURNSTILE_ACTION}
          onToken={(t) => {
            token.current = t;
          }}
        />
        {problem?.on === "form" ? (
          <p role="alert" className="text-danger text-sm">
            {problem.text}
          </p>
        ) : null}
        <button
          type="submit"
          className={primaryButtonClass}
          disabled={!hydrated || state === "sending"}
          data-hydrating={hydrated ? undefined : ""}
          aria-describedby={hydrated ? undefined : preparingId}
        >
          {state === "sending" ? "Sending…" : "Email me a link"}
        </button>
        <PreparingHint id={preparingId} hydrated={hydrated} what="Asking for a link" />
      </form>
      <div className="text-ink-2 flex flex-col gap-2 text-sm">
        <p>Moz Rewards admin? Ask another admin owner to send you a link.</p>
        <p>
          Customer? You don&apos;t have a password.{" "}
          <Link href="/sign-in" prefetch={false} className={textLink}>
            Sign in with an email link or Google
          </Link>
          .
        </p>
      </div>
      <BackToSignIn />
    </>
  );
}

function BackToSignIn(): React.JSX.Element {
  return (
    <Link href="/staff/sign-in" prefetch={false} className={`${textLink} hit-44 text-sm`}>
      Back to staff sign-in
    </Link>
  );
}
