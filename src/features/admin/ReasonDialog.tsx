"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { TextArea, TextField } from "@/components/ui/TextField";
import { networkErrorMessage } from "@/features/auth/network";
import { ADMIN_REASON } from "@/lib/shop-admin";

/*
 * The admin "reason" dialog (P2-12 shops, P2-13 customers): a reason of 10–500 characters kept in the admin's own
 * table (never in audit meta), optionally a value typed to confirm a destructive step. The server checks it all
 * again; a refusal comes back as a Problem shown on its field. A send that never reaches the server (offline) shows
 * the network message on the dialog's field and keeps what was typed (P2-C close QA).
 */

/** A refused submit: the message and the field it belongs to (the code field, else the reason). */
export type Problem = { message: string; on: "reason" | "code" } | null;

export const problemOf = (error: {
  message: string;
  fieldErrors?: Record<string, string[] | undefined>;
}): NonNullable<Problem> => {
  const code = error.fieldErrors?.["confirmCode"]?.[0];
  if (code) return { message: code, on: "code" };
  return { message: error.fieldErrors?.["reason"]?.[0] ?? error.message, on: "reason" };
};

export function ReasonDialog({
  open,
  title,
  description,
  confirm,
  destructive = false,
  testId,
  withoutReason = false,
  confirmCode,
  confirmLabel,
  min = ADMIN_REASON.min,
  max = ADMIN_REASON.max,
  label = "Reason",
  hint,
  reasonHint,
  confirmHint,
  onClose,
  submit,
}: {
  open: boolean;
  title: string;
  description: string;
  confirm: string;
  destructive?: boolean;
  testId: string;
  /** No reason field: the typed value alone confirms (P2-13 erasure, whose reason is the open deletion request). */
  withoutReason?: boolean;
  /** When set, the admin types this value (a shop code, a member ID) to confirm. */
  confirmCode?: string;
  /** The typed field's label, e.g. "Type the shop code ABC123 to confirm". */
  confirmLabel?: string;
  /** The shortest text accepted when it differs from the usual 10 (a moderation reason: 3, P4-04; a fraud flag's note: 1, P4-08). */
  min?: number;
  /** The reason's longest length when the action allows fewer than the usual 500 (removing an offer: 300). */
  max?: number;
  /** The text field's label when it isn't a reason (P4-08: "Note", "Message to the shop"). */
  label?: string;
  /** Help under the text field; defaults to the length rule and "It is kept in the audit log." */
  hint?: string;
  /** Who reads the reason, when it isn't only the audit log (a moderation reason goes to the seller). */
  reasonHint?: string;
  /** Help text under the typed field: what to type, so the label itself stays short enough for a 320px dialog. */
  confirmHint?: string;
  onClose: () => void;
  /** The problem to show, or null when it worked. */
  submit: (reason: string, confirmCode?: string) => Promise<Problem>;
}): React.JSX.Element {
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<NonNullable<Problem> | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const length = reason.trim().length;
  const fits = withoutReason || (length >= min && length <= max);
  // A code or member ID is short and upper case; an email address (an account with no member ID) is neither.
  const typedIsCode = (confirmCode?.length ?? 0) <= 12;
  const codeTyped = confirmCode === undefined || typed.trim().length > 0;

  async function send(): Promise<void> {
    setBusy(true);
    try {
      const problem = await submit(reason, confirmCode === undefined ? undefined : typed);
      if (problem) {
        setError(problem);
        setTries((n) => n + 1);
        return;
      }
      setReason("");
      setTyped("");
    } catch {
      setError({ message: networkErrorMessage(), on: withoutReason ? "code" : "reason" });
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title={title}
      description={description}
      footer={
        <Button
          block
          variant={destructive ? "destructive" : "molten"}
          celebrate={false}
          type="submit"
          form={formId}
          loading={busy}
          disabled={!fits || !codeTyped}
          data-testid={`${testId}-confirm`}
        >
          {confirm}
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (fits && codeTyped && !busy) void send();
        }}
      >
        {withoutReason ? null : (
          <div className="flex flex-col gap-2">
            <TextArea
              label={label}
              hint={
                hint ??
                `${String(min)} to ${String(max)} characters. ${reasonHint ?? "It is kept in the audit log."}`
              }
              rows={4}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              error={error?.on === "reason" ? error.message : undefined}
              errorKey={tries}
              data-testid={`${testId}-reason`}
            />
            <span
              className={
                length > max
                  ? "text-small text-danger tabular-nums"
                  : "text-small text-ink-2 tabular-nums"
              }
            >
              {length} / {max}
            </span>
          </div>
        )}
        {confirmCode !== undefined ? (
          <TextField
            label={confirmLabel ?? `Type ${confirmCode} to confirm`}
            hint={confirmHint}
            autoComplete="off"
            autoCapitalize={typedIsCode ? "characters" : "none"}
            spellCheck={false}
            maxLength={typedIsCode ? 12 : 254}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setError(null);
            }}
            error={error?.on === "code" ? error.message : undefined}
            errorKey={tries}
            data-testid={`${testId}-code`}
          />
        ) : null}
      </form>
    </ResponsiveDialog>
  );
}
