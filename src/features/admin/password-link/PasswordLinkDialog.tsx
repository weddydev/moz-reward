"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { RadioGroup } from "@/components/ui/Radio";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import type { PasswordResetRole } from "@/lib/password-reset";
import type { StaffResetCheck } from "@/lib/staff-second-factor";
import { checksFor } from "../shops/ResetTwoStep";
import { StepUpDialog } from "../StepUpDialog";
import { sendPasswordLinkAction, stepUpForPasswordLinkAction } from "./actions";

/*
 * "Send password link" (P5-14; docs/plans/fu-A-pwreset.md rule 1), admin owner only: from the Team page to another admin,
 * from a shop's page to someone on its team. How the person was checked, then a fresh code from the admin's own
 * authenticator, then the mail is queued. The admin never sees the link. A refusal comes back into the dialog with the
 * answer kept. The server and the database check it all again.
 */

const ANSWER_LOST =
  "We lost the connection. The link may be on its way. Close this and look at the list before you send another.";
const OFFLINE =
  "You're offline. The link may be on its way. Reload this page when you're back online and look at the list.";

const HINT: Readonly<Record<PasswordResetRole, string>> = {
  admin: "Use a number or contact you already had, not one you were given.",
  owner:
    "Ring the number in the application, not one you were given, and not if that phone is the one they lost.",
  staff:
    "Ring the shop's owner on the number in the application, not one you were given, and not if that phone is lost.",
};

export type PasswordLinkTarget = {
  userId: string;
  name: string;
  /** The shop whose page this is; null on the Team page, where everyone is an admin. */
  shopId: string | null;
  role: PasswordResetRole;
};

export function PasswordLinkDialog({
  open,
  onClose,
  target: { userId, name, shopId, role },
}: {
  open: boolean;
  onClose: () => void;
  target: PasswordLinkTarget;
}): React.JSX.Element {
  const router = useRouter();
  const formId = useId();
  const [confirming, setConfirming] = useState(false);
  const [checkedBy, setCheckedBy] = useState<StaffResetCheck | null>(null);
  const [error, setError] = useState<string | null>(null);

  const close = (): void => {
    setConfirming(false);
    setCheckedBy(null);
    setError(null);
    onClose();
  };

  const send = async (): Promise<void> => {
    if (checkedBy === null) return;
    const sent = await withNetworkGuard(() =>
      sendPasswordLinkAction({ userId, shopId, checkedBy }),
    );
    if (!sent.ok) {
      // No answer: it may have been sent. The list behind the dialog says so once it is read again.
      const online = navigator.onLine;
      setError(online ? ANSWER_LOST : OFFLINE);
      setConfirming(false);
      if (online) router.refresh();
      return;
    }
    if (!sent.value.ok) {
      setError(sent.value.error.message);
      setConfirming(false);
      return;
    }
    close();
    toast(`We're emailing ${name} a link to choose a new password.`, "success");
    router.refresh();
  };

  return (
    <>
      <ResponsiveDialog
        open={open && !confirming}
        onClose={close}
        title={`Send ${name} a password link?`}
        description="We email them a link to choose a new password. It works once, for 30 minutes. They still need their authenticator app or a backup code to sign in."
        footer={
          <Button
            block
            celebrate={false}
            type="submit"
            form={formId}
            disabled={checkedBy === null}
            data-testid="password-link-continue"
          >
            Continue
          </Button>
        }
      >
        <form
          id={formId}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (checkedBy === null) return;
            setError(null);
            setConfirming(true);
          }}
        >
          {/* First: the dialog opens at its top, and on a phone the end is below the fold. */}
          {error === null ? null : (
            <p role="alert" className="text-body text-danger" data-testid="password-link-error">
              {error}
            </p>
          )}
          {role === "admin" ? null : (
            <p className="text-body text-ink-2">
              They can do this themselves with “Forgotten your password?” on the staff sign-in page.
              Send a link only if that doesn&apos;t work for them.
            </p>
          )}
          <p className="text-body text-ink-2">
            Never act on the call or email that asks for this. Check who they are first, and never
            ask for a password or a code.
          </p>
          <RadioGroup
            label="How did you check who they are?"
            name={`${formId}-check`}
            // An admin has no application to ring: the two checks that don't rest on its number.
            options={checksFor(role === "admin" ? "staff" : role, role === "admin")}
            value={checkedBy ?? ("" as StaffResetCheck)}
            onChange={setCheckedBy}
            hint={HINT[role]}
          />
          <p className="text-small text-ink-2">
            Lost their phone and backup codes too? Send this first. You can reset their two-step 3
            days after they change the password.
          </p>
        </form>
      </ResponsiveDialog>
      <StepUpDialog
        open={open && confirming}
        description={`This emails ${name} a link to choose a new password. Enter the code from your own authenticator app.`}
        confirm="Confirm and send"
        testId="password-link-step-up"
        verify={(proof) => stepUpForPasswordLinkAction({ userId, ...proof })}
        onClose={() => {
          setConfirming(false);
        }}
        onConfirmed={send}
      />
    </>
  );
}

/** The button and its dialog, for one row of a shop's Team list. */
export function SendPasswordLink({ target }: { target: PasswordLinkTarget }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size={46}
        onClick={() => {
          setOpen(true);
        }}
        aria-label={`Send password link to ${target.name}`}
        data-testid="password-link"
      >
        Send password link
      </Button>
      <PasswordLinkDialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        target={target}
      />
    </>
  );
}
