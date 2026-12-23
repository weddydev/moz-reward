"use client";

import { useRouter, useSearchParams } from "next/navigation";
import QRCode from "qrcode";
import { useId, useRef, useState } from "react";
import { TextField } from "@/components/ui/TextField";
import { PORTAL_HOME } from "@/features/portal/routes";
import { authClient } from "@/lib/auth-client";
import { safeReturnTo } from "@/lib/return-to";
import { formString, formValue, useHydrated } from "@/lib/use-hydrated";
import { colourTokens } from "@/styles/tokens";
import { primaryButtonClass, secondaryButtonClass } from "./AuthCard";
import { clearAccountDataOnDevice } from "./clear-device";
import { withNetworkGuard } from "./network";

type Enrolment = { qr: string; secret: string; backupCodes: string[] };

/**
 * `afterEnrol` (P2-04 invite page): runs once the authenticator is on, instead of signing out and going to the
 * staff sign-in. Returns an error message to show, or null when it has moved on.
 */
export function EnrolTotp({
  afterEnrol,
}: { afterEnrol?: () => Promise<string | null> } = {}): React.JSX.Element {
  const router = useRouter();
  const returnTo = safeReturnTo(useSearchParams().get("returnTo"), PORTAL_HOME);
  const ids = { password: useId(), code: useId(), error: useId() };
  const hydrated = useHydrated();
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [savedCodes, setSavedCodes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A code the server refused (or too short): shown on the code field itself, which takes focus (P2-16). */
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeTries, setCodeTries] = useState(0);
  const codeField = useRef<HTMLInputElement>(null);
  const badCode = (message: string): void => {
    setCodeError(message);
    setCodeTries((n) => n + 1);
    codeField.current?.focus();
  };

  async function start(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = formString(new FormData(form).get("password"));
    if (!password) {
      setError("Please confirm your password.");
      return;
    }
    setBusy(true);
    setError(null);
    const call = await withNetworkGuard(() => authClient.twoFactor.enable({ password }));
    setBusy(false);
    if (!call.ok) {
      setError(call.message);
      return;
    }
    const { data, error: err } = call.value;
    if (err || !("totpURI" in data)) {
      setError("Password is incorrect.");
      return;
    }
    const secret = new URL(data.totpURI).searchParams.get("secret") ?? "";
    const qr = await QRCode.toDataURL(data.totpURI, {
      margin: 1,
      width: 220,
      color: { dark: colourTokens.ink, light: colourTokens.surface },
    });
    form.reset();
    setEnrolment({ qr, secret, backupCodes: data.backupCodes });
  }

  async function confirm(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = formValue(e.currentTarget, "code");
    if (code.replace(/\s/g, "").length < 6) {
      badCode("Please enter the 6-digit code.");
      return;
    }
    setBusy(true);
    setError(null);
    setCodeError(null);
    const call = await withNetworkGuard(() =>
      authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") }),
    );
    if (!call.ok) {
      setBusy(false);
      setError(call.message);
      return;
    }
    if (call.value.error) {
      setBusy(false);
      // Not about the code: the link was used, closed or replaced meanwhile (P5-14), so the server's words are shown.
      if (call.value.error.status === 403 && call.value.error.message) {
        setError(call.value.error.message);
        return;
      }
      badCode("That code didn't work. Check the time on your phone and try again.");
      return;
    }
    if (afterEnrol) {
      const problem = await afterEnrol();
      if (problem) {
        setBusy(false);
        setError(problem);
      }
      return;
    }
    // Start a fresh, MFA-verified session. A sign-out clears what the account left on this phone
    // (P1-C, P3-A closes; the kept card and Wallet, P5-02).
    const out = await authClient.signOut();
    if (!out.error) await clearAccountDataOnDevice();
    router.push(`/staff/sign-in?enrolled=1&returnTo=${encodeURIComponent(returnTo)}`);
  }

  if (!enrolment) {
    return (
      <form
        method="post"
        onSubmit={(e) => void start(e)}
        className="flex flex-col gap-3"
        noValidate
      >
        <p className="text-ink-2">
          Staff and admin accounts need two-step verification. You&apos;ll need an authenticator app
          such as Google Authenticator, Microsoft Authenticator or 1Password.
        </p>
        <TextField
          id={ids.password}
          label="Confirm your password"
          type="password"
          autoComplete="current-password"
          required
          name="password"
          aria-describedby={error ? ids.error : undefined}
        />
        {error ? (
          <p id={ids.error} role="alert" className="text-danger text-small">
            {error}
          </p>
        ) : null}
        <button type="submit" className={primaryButtonClass} disabled={!hydrated || busy}>
          {busy ? "Setting up…" : "Set up two-step verification"}
        </button>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ol className="text-ink-2 list-decimal space-y-1 pl-5">
        <li>Scan this code with your authenticator app.</li>
        <li>Save your backup codes somewhere safe.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      {/* eslint-disable-next-line @next/next/no-img-element -- data: URL QR, not an optimisable asset */}
      <img
        src={enrolment.qr}
        width={220}
        height={220}
        alt="QR code for your authenticator app"
        className="self-center rounded-md"
      />
      <details className="text-small">
        <summary className="hit-44 cursor-pointer font-semibold">
          Can&apos;t scan? Enter this key
        </summary>
        <code className="bg-surface-2 mt-2 block rounded-sm p-2 break-all">{enrolment.secret}</code>
      </details>
      <div>
        <p className="text-small font-semibold">Backup codes (each works once)</p>
        <ul
          className="bg-surface-2 text-small mt-2 grid grid-cols-2 gap-1 rounded-md p-3 font-mono tabular-nums"
          data-testid="backup-codes"
        >
          {enrolment.backupCodes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <button
          type="button"
          className={`${secondaryButtonClass} mt-2`}
          onClick={() => {
            navigator.clipboard.writeText(enrolment.backupCodes.join("\n")).then(
              () => {
                setSavedCodes(true);
              },
              // Clipboard permission denied or unavailable: say so instead of failing silently.
              () => {
                setError("Couldn't copy. Select the codes above and copy them manually.");
              },
            );
          }}
        >
          {savedCodes ? "Copied" : "Copy backup codes"}
        </button>
      </div>
      <form
        method="post"
        onSubmit={(e) => void confirm(e)}
        className="flex flex-col gap-3"
        noValidate
      >
        <TextField
          ref={codeField}
          id={ids.code}
          label="6-digit code"
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9 ]*"
          maxLength={7}
          required
          name="code"
          error={codeError ?? undefined}
          errorKey={codeTries}
          onChange={() => {
            setCodeError(null);
          }}
          aria-describedby={error ? ids.error : undefined}
        />
        {error ? (
          <p id={ids.error} role="alert" className="text-danger text-small">
            {error}
          </p>
        ) : null}
        <button type="submit" className={primaryButtonClass} disabled={!hydrated || busy}>
          {busy ? "Checking…" : "Turn on two-step verification"}
        </button>
      </form>
    </div>
  );
}
