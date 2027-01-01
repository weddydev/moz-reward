"use client";

import { useId, useState } from "react";
import { TextField } from "@/components/ui/TextField";
import { authClient } from "@/lib/auth-client";
import { REVIEW_SIGN_IN_PATH } from "@/lib/review-access";
import { formValue, useHydrated } from "@/lib/use-hydrated";
import { primaryButtonClass } from "./AuthCard";
import { UNEXPECTED_ERROR_MESSAGE, withNetworkGuard } from "./network";
import { PreparingHint } from "./PreparingHint";

/** The server's own words for a refusal and our limiter; plain words for everything else. */
function refusalText(err: { status: number; message?: string | undefined }): string {
  const text = err.message?.trim();
  if (err.status === 401) return text || "That didn't work. Check the email and the code.";
  if (err.status === 404) return "This sign-in is closed at the moment.";
  if (err.status === 429) return text || "Too many attempts. Please wait and try again.";
  if (err.status === 503)
    return text || "Sign-in is briefly unavailable. Please try again in a minute.";
  return UNEXPECTED_ERROR_MESSAGE;
}

/** W7 (C-327): the email and the review code for Google Play's reviewers; the server judges both. */
export function ReviewSignInForm(): React.JSX.Element {
  const errorId = useId();
  const preparingId = useId();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = formValue(e.currentTarget, "email");
    const code = formValue(e.currentTarget, "code");
    if (!email || !code) {
      setError("Please enter the email and the review code.");
      return;
    }
    setBusy(true);
    setError(null);
    const call = await withNetworkGuard(() =>
      authClient.$fetch(REVIEW_SIGN_IN_PATH, { method: "POST", body: { email, code } }),
    );
    const problem = !call.ok
      ? call.message
      : call.value.error
        ? refusalText(call.value.error)
        : null;
    if (problem !== null) {
      setBusy(false);
      setError(problem);
      return;
    }
    // A full page load: the customer layout reads the new session. The button stays busy until the page goes.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/wallet");
  }

  return (
    <form method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" noValidate>
      <TextField
        label="Email"
        type="email"
        name="email"
        autoComplete="off"
        required
        maxLength={254}
        aria-describedby={error ? errorId : undefined}
      />
      <TextField
        label="Review code"
        type="text"
        name="code"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        required
        maxLength={64}
        aria-describedby={error ? errorId : undefined}
      />
      {error ? (
        <p id={errorId} role="alert" className="text-danger text-sm">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!hydrated || busy}
        aria-describedby={hydrated ? undefined : preparingId}
      >
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <PreparingHint id={preparingId} hydrated={hydrated} />
    </form>
  );
}
