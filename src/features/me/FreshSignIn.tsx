"use client";

import { Card } from "@/components/ui/Card";
import { CustomerSignInForm } from "@/features/auth/CustomerSignInForm";

/**
 * "Sign in again" for a step that wants a recent sign-in (P5-01 plan §2 [10], §4 [6]: deleting the account, changing
 * the phone number). An email link to the signed-in account's own address only (shown, not editable), returning to
 * `returnTo`; never Google, so it also works inside an app's WebView.
 */
export function FreshSignIn({
  email,
  returnTo,
  reason,
}: {
  email: string;
  returnTo: string;
  reason: string;
}): React.JSX.Element {
  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="fresh-sign-in">
      <h2 className="text-h3">Sign in again</h2>
      <p className="text-body text-ink-2">{reason}</p>
      <CustomerSignInForm googleEnabled={false} lockedEmail={email} returnTo={returnTo} />
    </Card>
  );
}
