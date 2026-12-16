"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { TextField } from "@/components/ui/TextField";
import { thrownErrorMessage } from "@/features/auth/network";
import { usePasskeyStepUp } from "@/features/auth/passkey-step-up";
import { proveWithPasskey } from "@/features/auth/prove-with-passkey";
import { signInAgainHref } from "@/features/auth/SignInAgain";
import type { StepUpProof } from "@/lib/step-up-proof";
import type { ActionResult } from "@/server/actionTemplate";

/*
 * The admin "confirm it's you" dialog (P2-12 shop close, P2-13 recovery approval and erasure): the admin types a
 * current code from their authenticator app; the server's step-up action turns it into one single-use grant for
 * that one shop, request or account, then `onConfirmed` re-sends the action that needed it. An admin without an
 * authenticator gets a link to Security settings instead of the field (FORBIDDEN from the step-up action).
 * A call that never reaches the server (offline) shows the network message on the code field, never an unhandled
 * rejection or a stuck button (P2-C close QA).
 * P5-07 (plan row 6): an account with a passkey may use it instead of the code ("Use a passkey": the same action
 * twice, options then the assertion; `proveWithPasskey`). A passkey failure shows on the code field.
 */

const digits = (v: string): string => v.replace(/\D/g, "").slice(0, 6);

/** Help under the short "Authenticator code" label, which must fit a 320px dialog in full (P2-C close QA). */
export const STEP_UP_CODE_HINT = "The 6-digit code your authenticator app shows now.";

export function StepUpDialog({
  open,
  description,
  confirm,
  destructive = false,
  testId,
  verify,
  onClose,
  onConfirmed,
}: {
  open: boolean;
  /** What the code confirms, e.g. "Closing a shop can't be undone. Enter the code from your authenticator app." */
  description: string;
  /** The button's label, e.g. "Confirm and close". */
  confirm: string;
  destructive?: boolean;
  /** Prefix of the test ids: `<testId>-code`, `<testId>-confirm`, `<testId>-passkey`, `<testId>-blocked`. */
  testId: string;
  /** The step-up action for this one target, called with the proof (a code, or a passkey request / assertion). */
  verify: (proof: StepUpProof) => Promise<ActionResult<unknown>>;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}): React.JSX.Element {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [blocked, setBlocked] = useState<string | null>(null);
  /** The session ended while the dialog was open: no code can help, so it says so with a way back (P2-C QA Q8). */
  const [signedOut, setSignedOut] = useState<string | null>(null);
  const path = usePathname();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();

  async function send(withPasskey = false): Promise<void> {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    try {
      const res = withPasskey ? await proveWithPasskey(verify) : await verify({ code });
      if (!res.ok) {
        // No authenticator → Security settings; a passkey refusal (none left, wrong one) is said on the field.
        if (res.error.code === "FORBIDDEN" && !withPasskey) setBlocked(res.error.message);
        else if (res.error.code === "UNAUTHENTICATED") setSignedOut(res.error.message);
        else setError(res.error.fieldErrors?.["code"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setCode("");
      setError(undefined);
      await onConfirmed();
    } catch (err) {
      // verify() or onConfirmed() threw: a lost request says so; a bug is reported, not called a network error.
      setError(thrownErrorMessage(err));
      setTries((n) => n + 1);
    } finally {
      (withPasskey ? setPasskeyBusy : setBusy)(false);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setCode("");
        setError(undefined);
        onClose();
      }}
      title="Confirm it's you"
      description={description}
      initialFocus={field}
      footer={
        signedOut ? (
          <Link
            href={signInAgainHref("/staff/sign-in", path)}
            className={buttonClasses({ block: true })}
          >
            Sign in
          </Link>
        ) : blocked ? (
          <Link href="/staff/security" className={buttonClasses({ block: true })}>
            Open Security settings
          </Link>
        ) : (
          <Button
            block
            variant={destructive ? "destructive" : "molten"}
            celebrate={false}
            type="submit"
            form={formId}
            loading={busy}
            disabled={code.length !== 6 || passkeyBusy}
            data-testid={`${testId}-confirm`}
          >
            {confirm}
          </Button>
        )
      }
    >
      {signedOut ? (
        <p role="alert" className="text-body" data-testid={`${testId}-signed-out`}>
          {signedOut}
        </p>
      ) : blocked ? (
        <p role="alert" className="text-body" data-testid={`${testId}-blocked`}>
          {blocked}
        </p>
      ) : (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length === 6 && !busy && !passkeyBusy) void send();
          }}
          className="flex flex-col gap-3"
        >
          <TextField
            ref={field}
            label="Authenticator code"
            hint={STEP_UP_CODE_HINT}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => {
              setCode(digits(e.target.value));
              setError(undefined);
            }}
            error={error}
            errorKey={tries}
            data-testid={`${testId}-code`}
          />
          {passkey ? (
            <Button
              type="button"
              variant="ghost"
              size={46}
              loading={passkeyBusy}
              disabled={busy}
              onClick={() => {
                if (!passkeyBusy) void send(true);
              }}
              data-testid={`${testId}-passkey`}
            >
              Use a passkey
            </Button>
          ) : null}
        </form>
      )}
    </ResponsiveDialog>
  );
}
