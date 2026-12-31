"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Turnstile } from "@/components/security/Turnstile";
import { TextField } from "@/components/ui/TextField";
import { afterStaffSignIn, PORTAL_HOME } from "@/features/portal/routes";
import { authClient } from "@/lib/auth-client";
import { FORGOT_PASSWORD_PATH, passwordChangedNotice } from "@/lib/password-reset";
import { safeReturnTo } from "@/lib/return-to";
import { INVITE_PATH, inviteDoneNotice } from "@/lib/staff-invite";
import { TURNSTILE_HEADER, TURNSTILE_REQUIRED_CODE } from "@/lib/turnstile";
import { formString, formValue, useHydrated } from "@/lib/use-hydrated";
import { noticeClass, primaryButtonClass, secondaryButtonClass } from "./AuthCard";
import { withNetworkGuard } from "./network";
import { useWebAuthn } from "./passkey-step-up";
import { PreparingHint } from "./PreparingHint";

const GENERIC = "Email or password is incorrect.";
/** The server's code for a right password that opens nothing after a two-step reset (P5-14, auth.ts). */
const TWO_STEP_LINK_NEEDED = "TWO_STEP_LINK_NEEDED";

/**
 * Our limiter (429) and fail-closed (503) answers say what to do next, so show them; a proxy's bare 429/503
 * (no message) gets copy that fits its status. So does the answer to a right password after a two-step reset, which
 * says what to open next (P5-14). Anything else stays generic (no account enumeration).
 */
function serverMessage(
  err: { status: number; code?: string | undefined; message?: string | undefined },
  fallback: string,
): string {
  const text = err.message?.trim();
  if (err.status === 429) return text || "Too many attempts. Please wait and try again.";
  if (err.status === 503)
    return text || "Sign-in is briefly unavailable. Please try again in a minute.";
  if (err.code === TWO_STEP_LINK_NEEDED && text) return text;
  return fallback;
}

export function StaffSignInForm(): React.JSX.Element {
  const router = useRouter();
  const params = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"), PORTAL_HOME);
  const inviteDone = inviteDoneNotice(params);
  const passwordChanged = passwordChangedNotice(params);
  const ids = { email: useId(), password: useId(), code: useId(), error: useId() };
  const [step, setStep] = useState<"password" | "code">("password");
  const [useBackup, setUseBackup] = useState(false);
  const hydrated = useHydrated();
  const preparingId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Security check (P0-19): an account past its failure limit needs a Turnstile token with the password.
  // The widget appears only then; while it works the button says "Checking…", and when its token arrives the
  // form re-sends itself, so most people see no extra step. A token is single-use: each attempt spends the
  // current one and the widget re-arms (new `round`).
  const [check, setCheck] = useState<{ round: number } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const checkToken = useRef("");
  const resendOnToken = useRef(false);
  const passwordForm = useRef<HTMLFormElement>(null);
  // P5-07: "Sign in with a passkey" only in a browser that has WebAuthn (known after mount: no hydration mismatch).
  const passkeys = useWebAuthn();

  function waitForCheck() {
    resendOnToken.current = true;
    setWaiting(true);
  }

  function onCheckToken(token: string) {
    checkToken.current = token;
    if (!resendOnToken.current) return;
    if (token) {
      resendOnToken.current = false;
      setWaiting(false);
      passwordForm.current?.requestSubmit();
    } else {
      // The widget expired or failed to load (Cloudflare's error/expired callbacks).
      resendOnToken.current = false;
      setWaiting(false);
      setError("The security check didn't load. Please refresh the page and try again.");
    }
  }

  async function submitPassword(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = formValue(e.currentTarget, "email");
    const password = formString(new FormData(e.currentTarget).get("password"));
    if (!email || !password) {
      setError("Please enter your email and password.");
      return;
    }
    const token = checkToken.current;
    if (check && !token) {
      setError(null);
      waitForCheck(); // sends as soon as the check finishes
      return;
    }
    checkToken.current = "";
    setBusy(true);
    setError(null);
    const call = await withNetworkGuard(() =>
      authClient.signIn.email({
        email,
        password,
        ...(token ? { fetchOptions: { headers: { [TURNSTILE_HEADER]: token } } } : {}),
      }),
    );
    setBusy(false);
    if (check) setCheck({ round: check.round + 1 }); // the token was spent: re-arm the widget
    if (!call.ok) {
      setError(call.message);
      return;
    }
    const { data, error: err } = call.value;
    if (err) {
      if (err.code === TURNSTILE_REQUIRED_CODE) {
        if (token) {
          // The check itself failed: say so, and let the person retry by hand with a fresh widget.
          setError(err.message?.trim() || "The security check didn't work. Please try it again.");
        } else {
          setCheck({ round: 0 });
          waitForCheck();
        }
        return;
      }
      setError(serverMessage(err, GENERIC));
      return;
    }
    if ("twoFactorRedirect" in data && data.twoFactorRedirect) {
      setStep("code");
      return;
    }
    // Signed in but 2FA not set up yet: staff/admin must enrol before any portal access. Someone who came from their
    // link goes straight back to it, where they set it up (P5-14); the security page only says to open that link.
    if (returnTo === INVITE_PATH) {
      router.push(INVITE_PATH);
      return;
    }
    router.push(`/staff/security?returnTo=${encodeURIComponent(returnTo)}`);
  }

  /**
   * P5-07 (plan row 6): a passkey is both factors (user verification required), so it signs in without the password
   * and code. The server applies the same limits, the admin IP allowlist (C-24) and the MFA session flag.
   */
  async function signInWithPasskey() {
    setBusy(true);
    setError(null);
    const call = await withNetworkGuard(async () => {
      const { passkeyAuthClient } = await import("@/lib/auth-client-passkey");
      return passkeyAuthClient.signIn.passkey();
    });
    if (!call.ok) {
      setBusy(false);
      setError(call.message);
      return;
    }
    const err = call.value.error;
    if (err) {
      setBusy(false);
      setError(
        "code" in err && (err.code === "AUTH_CANCELLED" || err.code === "ERROR_CEREMONY_ABORTED")
          ? "The passkey sign-in was cancelled. Try again, or use your email and password."
          : serverMessage(
              {
                status: err.status,
                message: err.message,
                code: "code" in err && typeof err.code === "string" ? err.code : undefined,
              },
              "That passkey didn't work. Try again, or use your email and password.",
            ),
      );
      return;
    }
    // A full page load: the portal layouts read the new session.
    window.location.assign(afterStaffSignIn(returnTo));
  }

  async function submitCode(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = formValue(e.currentTarget, "code");
    if (!code) {
      setError("Please enter your code.");
      return;
    }
    setBusy(true);
    setError(null);
    const call = await withNetworkGuard(() =>
      useBackup
        ? authClient.twoFactor.verifyBackupCode({ code })
        : authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") }),
    );
    setBusy(false);
    if (!call.ok) {
      setError(call.message);
      return;
    }
    const codeError = call.value.error;
    if (codeError) {
      setError(
        serverMessage(
          codeError,
          useBackup
            ? "That backup code didn't work. Each code works once — try another one."
            : "That code didn't work. Check your authenticator app and try again.",
        ),
      );
      return;
    }
    // A full page load: the portal layouts read the new session, and `/portal` is a redirect, not a page.
    window.location.assign(afterStaffSignIn(returnTo));
  }

  const errorEl = error ? (
    <p id={ids.error} role="alert" className="text-danger text-sm">
      {error}
    </p>
  ) : null;

  if (step === "code") {
    return (
      <form
        method="post"
        onSubmit={(e) => void submitCode(e)}
        className="flex flex-col gap-3"
        noValidate
      >
        <TextField
          id={ids.code}
          label={useBackup ? "Backup code" : "6-digit code from your authenticator app"}
          autoComplete="one-time-code"
          inputMode={useBackup ? "text" : "numeric"}
          pattern={useBackup ? undefined : "[0-9 ]*"}
          maxLength={useBackup ? 32 : 7}
          required
          autoFocus
          name="code"
          aria-describedby={error ? ids.error : undefined}
        />
        {errorEl}
        <button type="submit" className={primaryButtonClass} disabled={!hydrated || busy}>
          {busy ? "Checking…" : "Verify"}
        </button>
        <button
          type="button"
          className="text-gold-deep text-sm font-semibold underline-offset-4 hover:underline"
          onClick={() => {
            setUseBackup((v) => !v);
            setError(null);
          }}
        >
          {useBackup ? "Use authenticator app instead" : "Use a backup code"}
        </button>
      </form>
    );
  }

  return (
    <form
      ref={passwordForm}
      method="post"
      onSubmit={(e) => void submitPassword(e)}
      className="flex flex-col gap-3"
      noValidate
    >
      {params.get("enrolled") ? (
        <p role="status" className={`${noticeClass} text-sm`}>
          Two-step verification is on. Please sign in again with your code.
        </p>
      ) : null}
      {inviteDone ? (
        <p role="status" className={`${noticeClass} text-sm`} data-testid="joined-notice">
          {inviteDone}
        </p>
      ) : null}
      {passwordChanged ? (
        <p role="status" className={`${noticeClass} text-sm`} data-testid="password-changed-notice">
          {passwordChanged}
        </p>
      ) : null}
      <TextField
        id={ids.email}
        label="Email"
        type="email"
        autoComplete="username"
        required
        name="email"
        maxLength={254}
      />
      <TextField
        id={ids.password}
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        name="password"
        maxLength={128}
        aria-describedby={error ? ids.error : undefined}
      />
      {/* A real 44 px high, its margins inside the gaps: the field and the button beside it would cover a `hit-44`. */}
      <Link
        href={FORGOT_PASSWORD_PATH}
        prefetch={false}
        className="text-gold-deep -my-2.5 inline-flex min-h-11 items-center self-start text-sm font-semibold underline-offset-4 hover:underline"
      >
        Forgotten your password?
      </Link>
      {/* Always mounted, so screen readers announce the text when the check starts (a live region that
          appears together with its content is often not read). */}
      <p role="status" className={check ? `${noticeClass} text-sm` : "sr-only"}>
        {!check
          ? ""
          : waiting
            ? "For your security, we're running a quick check before signing you in."
            : "A security check is on for this account. Press Continue to try again."}
      </p>
      {check ? <Turnstile key={check.round} action="staff-sign-in" onToken={onCheckToken} /> : null}
      {errorEl}
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!hydrated || busy || waiting}
        aria-describedby={hydrated ? undefined : preparingId}
      >
        {busy ? "Signing in…" : waiting ? "Checking…" : "Continue"}
      </button>
      {passkeys ? (
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={!hydrated || busy || waiting}
          onClick={() => void signInWithPasskey()}
          data-testid="passkey-sign-in"
        >
          Sign in with a passkey
        </button>
      ) : null}
      <PreparingHint id={preparingId} hydrated={hydrated} />
    </form>
  );
}
