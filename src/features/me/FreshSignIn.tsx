"use client";

import { useSyncExternalStore } from "react";
import { Card } from "@/components/ui/Card";
import { unsentOnDevice } from "@/features/auth/clear-device";
import { CustomerSignInForm } from "@/features/auth/CustomerSignInForm";
import { SignOutButton } from "@/features/auth/SignOutButton";

/** What is unsent never changes while this is on screen. */
const never = (): (() => void) => () => undefined;

/**
 * "Sign in again" for a step that wants a recent sign-in (P5-01 plan §2 [10], §4 [6]: deleting the account, changing
 * the phone number). An email link to the signed-in account's own address only (shown, not editable), returning to
 * `returnTo`; never Google, so it also works inside an app's WebView.
 *
 * `team`: the account also has a shop or admin role, whose sign-in is a password and a second factor only (an email
 * link would be refused, SECURITY §2). The staff sign-in page sends anyone still signed in straight on, so this
 * signs out first, and says so when that deletes something still waiting to be sent from this device.
 */
export function FreshSignIn({
  email,
  returnTo,
  reason,
  team = false,
}: {
  email: string;
  returnTo: string;
  reason: string;
  team?: boolean;
}): React.JSX.Element {
  const unsent = useSyncExternalStore(never, unsentOnDevice, () => false);
  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="fresh-sign-in">
      <h2 className="text-h3">Sign in again</h2>
      <p className="text-body text-ink-2">{reason}</p>
      {team ? (
        <>
          <p className="text-body text-ink-2">
            Your account is also a team account, so use the staff sign-in. We&apos;ll sign you out
            first and bring you back here.
            {unsent
              ? " Anything saved on this device that hasn't been sent yet, like a points request or feedback, will be deleted."
              : null}
          </p>
          <SignOutButton
            to={`/staff/sign-in?returnTo=${encodeURIComponent(returnTo)}`}
            label="Go to staff sign-in"
          />
        </>
      ) : (
        <CustomerSignInForm googleEnabled={false} lockedEmail={email} returnTo={returnTo} />
      )}
    </Card>
  );
}
