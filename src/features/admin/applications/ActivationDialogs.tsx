"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { TextArea, TextField } from "@/components/ui/TextField";
import { networkErrorMessage } from "@/features/auth/network";
import { usePasskeyStepUp } from "@/features/auth/passkey-step-up";
import { proveWithPasskey } from "@/features/auth/prove-with-passkey";
import { REJECTION_REASON } from "@/lib/billing";
import { rejectApplicationAction, stepUpForActivationAction } from "./actions";
import { STEP_UP_CODE_HINT } from "../StepUpDialog";

/** Six digits from an authenticator app, as typed. */
const digits = (v: string): string => v.replace(/\D/g, "").slice(0, 6);

/**
 * Screen 20's two dialogs (P2-09): the TOTP step-up that comes before an activation (bound to this application,
 * DECISIONS 2 Dec Q1; an admin without an authenticator is sent to Security settings), and the rejection with the
 * reason the applicant is emailed. P5-07: an account with a passkey may use it instead of the code.
 */
export function StepUpDialog({
  open,
  applicationId,
  onClose,
  onConfirmed,
}: {
  open: boolean;
  applicationId: string;
  onClose: () => void;
  onConfirmed: () => void;
}): React.JSX.Element {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [blocked, setBlocked] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();

  async function confirm(withPasskey = false): Promise<void> {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    try {
      const res = withPasskey
        ? await proveWithPasskey((proof) => stepUpForActivationAction({ applicationId, ...proof }))
        : await stepUpForActivationAction({ applicationId, code });
      if (!res.ok) {
        // P5-07: a passkey refusal is said on the field; only "no authenticator" goes to Security settings.
        if (res.error.code === "FORBIDDEN" && !withPasskey) setBlocked(res.error.message);
        else setError(res.error.fieldErrors?.["code"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setCode("");
      setError(undefined);
      onConfirmed();
    } catch {
      // Offline or a server error (CR-M1).
      setError(networkErrorMessage());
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
      description="Activating a shop makes its owner. Enter the code from your authenticator app."
      initialFocus={field}
      footer={
        blocked ? (
          <Link href="/staff/security" className={buttonClasses({ block: true })}>
            Open Security settings
          </Link>
        ) : (
          <Button
            block
            type="submit"
            form={formId}
            loading={busy}
            disabled={code.length !== 6 || passkeyBusy}
            data-testid="step-up-confirm"
          >
            Confirm and activate
          </Button>
        )
      }
    >
      {blocked ? (
        <p role="alert" className="text-body" data-testid="step-up-blocked">
          {blocked}
        </p>
      ) : (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length === 6 && !busy && !passkeyBusy) void confirm();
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
            data-testid="step-up-code"
          />
          {passkey ? (
            <Button
              type="button"
              variant="ghost"
              size={46}
              loading={passkeyBusy}
              disabled={busy}
              onClick={() => {
                if (!passkeyBusy) void confirm(true);
              }}
              data-testid="step-up-passkey"
            >
              Use a passkey
            </Button>
          ) : null}
        </form>
      )}
    </ResponsiveDialog>
  );
}

export function RejectDialog({
  open,
  applicationId,
  businessName,
  onClose,
  onDone,
  onStale,
}: {
  open: boolean;
  applicationId: string;
  businessName: string;
  onClose: () => void;
  onDone: () => void;
  /** Someone else decided it first (CONFLICT, a stale tab): a page-level answer, not a Reason error (QA minor 5). */
  onStale: (message: string) => void;
}): React.JSX.Element {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const length = reason.trim().length;
  const fits = length >= REJECTION_REASON.min && length <= REJECTION_REASON.max;

  async function reject(): Promise<void> {
    setBusy(true);
    try {
      const res = await rejectApplicationAction({ applicationId, reason });
      if (!res.ok) {
        if (res.error.code === "CONFLICT") {
          setReason("");
          setError(undefined);
          onStale(res.error.message);
          return;
        }
        setError(res.error.fieldErrors?.["reason"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setReason("");
      onDone();
    } catch {
      // Offline or a server error (CR-M1): the reason stays for a retry.
      setError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setError(undefined);
        onClose();
      }}
      title={`Reject ${businessName}?`}
      description="The applicant gets an email with your reason, so write it for them."
      footer={
        <Button
          block
          variant="destructive"
          type="submit"
          form={formId}
          loading={busy}
          disabled={!fits}
          data-testid="reject-confirm"
        >
          Reject application
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (fits && !busy) void reject();
        }}
      >
        <TextArea
          label="Reason"
          hint={`${String(REJECTION_REASON.min)} to ${String(REJECTION_REASON.max)} characters.`}
          rows={4}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setError(undefined);
          }}
          error={error}
          errorKey={tries}
          data-testid="reject-reason"
        />
        <span
          className={
            length > REJECTION_REASON.max
              ? "text-small text-danger tabular-nums"
              : "text-small text-ink-2 tabular-nums"
          }
        >
          {length} / {REJECTION_REASON.max}
        </span>
      </form>
    </ResponsiveDialog>
  );
}
