"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { RadioGroup } from "@/components/ui/Radio";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import {
  STAFF_RESET_CHECKS,
  type StaffResetCheck,
  staffResetCheckAllowed,
  staffResetCheckFits,
} from "@/lib/staff-second-factor";
import {
  resetStaffTwoStepAction,
  stepUpForStaffTwoStepResetAction,
} from "./reset-two-step-actions";
import { StepUpDialog } from "../StepUpDialog";

/*
 * "Reset two-step" on the shop page's Team list (P5-14; docs/plans/fu-A-mfareset.md rules 1–2), admin owner only. The
 * dialog asks the two questions of the identity check, then a fresh code from the admin's own authenticator, then resets.
 * A refusal comes back into the dialog with the answers kept. The server and the database check it all again.
 */

const LABEL: Readonly<Record<StaffResetCheck, string>> = {
  rang_owner: "Rang the owner back",
  owner_confirmed: "Owner confirmed their staff member",
  met_in_person: "Met in person",
  known_contact: "Another contact we already knew",
};

const ANSWER_LOST =
  "We lost the connection. The reset may have gone through. Close this and look at the Team list before you reset again.";
const OFFLINE =
  "You're offline. The reset may have gone through. Reload this page when you're back online and look at the Team list.";

/** The checks offered for this person: ringing the owner back is for owners, the owner's word is for staff. */
export function checksFor(
  role: "owner" | "staff",
  numberLost: boolean,
): { value: StaffResetCheck; label: string }[] {
  return STAFF_RESET_CHECKS.filter((c) => staffResetCheckFits(role, c, numberLost)).map(
    (value) => ({ value, label: LABEL[value] }),
  );
}

export function ResetTwoStep({
  shopId,
  userId,
  name,
  role,
  otherShops,
}: {
  shopId: string;
  userId: string;
  name: string;
  role: "owner" | "staff";
  /** Other shops they work at: the reset signs them out there too. */
  otherShops: number;
}): React.JSX.Element {
  const router = useRouter();
  const formId = useId();
  const [open, setOpen] = useState<"answers" | "step-up" | null>(null);
  const [lost, setLost] = useState<"no" | "yes" | null>(null);
  const [checkedBy, setCheckedBy] = useState<StaffResetCheck | null>(null);
  const [error, setError] = useState<string | null>(null);

  const close = (): void => {
    setOpen(null);
    setLost(null);
    setCheckedBy(null);
    setError(null);
  };
  const ready = lost !== null && checkedBy !== null;

  const reset = async (): Promise<void> => {
    if (lost === null || checkedBy === null) return;
    const sent = await withNetworkGuard(() =>
      resetStaffTwoStepAction({ shopId, userId, numberLost: lost === "yes", checkedBy }),
    );
    if (!sent.ok) {
      // No answer: the reset may have been done. The list behind the dialog says so once it is read again.
      const online = navigator.onLine;
      setError(online ? ANSWER_LOST : OFFLINE);
      setOpen("answers");
      if (online) router.refresh();
      return;
    }
    if (!sent.value.ok) {
      setError(sent.value.error.message);
      setOpen("answers");
      return;
    }
    close();
    toast(`Two-step reset for ${name}. We're emailing them a link to set it up again.`, "success");
    router.refresh();
  };

  return (
    <>
      <Button
        variant="ghost"
        size={46}
        onClick={() => {
          setOpen("answers");
        }}
        aria-label={`Reset two-step for ${name}`}
        data-testid="two-step-reset"
      >
        Reset two-step
      </Button>
      <ResponsiveDialog
        open={open === "answers"}
        onClose={close}
        title={`Reset two-step for ${name}?`}
        description={`Their authenticator app, backup codes and passkeys stop working and they're signed out everywhere${
          otherShops === 0
            ? ""
            : otherShops === 1
              ? ", including 1 other shop they work at"
              : `, including ${String(otherShops)} other shops they work at`
        }. We email them a link to set it up again.`}
        footer={
          <Button
            block
            variant="destructive"
            celebrate={false}
            type="submit"
            form={formId}
            disabled={!ready}
            data-testid="two-step-reset-continue"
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
            if (!ready) return;
            setError(null);
            setOpen("step-up");
          }}
        >
          {/* First: the dialog opens at its top, and on a phone the end is below the fold. */}
          {error === null ? null : (
            <p role="alert" className="text-body text-danger" data-testid="two-step-reset-error">
              {error}
            </p>
          )}
          <p className="text-body text-ink-2">
            Never act on the call or email that asks for this. Check who they are first, and never
            ask for a password or a code.
          </p>
          <RadioGroup
            label="Is the number in the shop's application the lost phone, or has its SIM been swapped or moved?"
            name={`${formId}-lost`}
            options={[
              { value: "no", label: "No" },
              { value: "yes", label: "Yes, or I'm not sure" },
            ]}
            value={lost ?? ("" as "no")}
            onChange={(v) => {
              setLost(v);
              if (checkedBy && !staffResetCheckAllowed(checkedBy, v === "yes")) setCheckedBy(null);
            }}
          />
          {lost === null ? null : (
            <RadioGroup
              label="How did you check who they are?"
              name={`${formId}-check`}
              options={checksFor(role, lost === "yes")}
              value={checkedBy ?? ("" as StaffResetCheck)}
              onChange={setCheckedBy}
              hint={
                lost === "yes"
                  ? "Don't ring that number. Meet them, or use a contact you knew before today."
                  : role === "owner"
                    ? "Ring the number in the application, not one you were given."
                    : "Ring the shop's owner on the number in the application, not one you were given."
              }
            />
          )}
          <p className="text-small text-ink-2">
            Not sure? Don&apos;t reset. Tell the other admin owner.
          </p>
        </form>
      </ResponsiveDialog>
      <StepUpDialog
        open={open === "step-up"}
        description={`This resets two-step for ${name}. Enter the code from your own authenticator app.`}
        confirm="Confirm and reset"
        destructive
        testId="two-step-reset-step-up"
        verify={(proof) => stepUpForStaffTwoStepResetAction({ shopId, userId, ...proof })}
        onClose={() => {
          setOpen("answers");
        }}
        onConfirmed={reset}
      />
    </>
  );
}
