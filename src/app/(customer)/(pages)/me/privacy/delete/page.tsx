import { ChevronLeft } from "lucide-react";
import { Suspense } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { OPERATOR } from "@/content/legal/operator";
import { DeleteStep } from "@/features/me/DeleteAccountForm";
import { DeletionExplainer } from "@/features/me/DeletionExplainer";
import { FreshSignIn } from "@/features/me/FreshSignIn";
import { DELETE_CONFIRM_PATH } from "@/lib/age";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import { type CustomerScope, decideAccountDeletion, requireAccountDeletion } from "@/server/authz";
import { isSoleOwner } from "@/server/authz/sole-owner";
import { gateCustomerRoute } from "@/server/portal/gate";
import { ownUnredeemedRewards } from "@/server/repos/account-deletion";
import { ownAccountEmail } from "@/server/repos/profiles";
import { ACCOUNT_DELETION_MESSAGES, deletionSignInFresh } from "@/server/services/account-deletion";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Delete my account" };

/**
 * Delete my account: the confirm (P5-01 plan §2; PRODUCT §17). What is deleted and kept, the customer's unredeemed
 * rewards per shop (brief: named before they agree), a required tick and the button. Shop team and admin accounts are
 * told to ask support, a shop's only owner to transfer or close it first (nothing to press). The service wants a sign-in in the last 15 minutes: an older one shows the
 * fresh sign-in panel instead of the button (the server checks again on the press).
 */
export default async function DeleteAccountConfirmPage(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/me/privacy/delete");
  const allowed = decideAccountDeletion(principal).ok
    ? await requireAccountDeletion(principal)
    : null;
  const soleOwner = !allowed && (await isSoleOwner(principal));
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pt-6 pb-10 lg:px-8 lg:pt-10">
      <TransitionLink
        href="/me/privacy"
        direction="back"
        className="hit-44 text-small text-ink-2 inline-flex items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Privacy and data
      </TransitionLink>
      <h1 className="text-h1">Delete my account</h1>
      {allowed ? (
        <Confirm
          scope={allowed.scope}
          // W7: Google Play's review account can't sign in again by email, and its press only ever answers the
          // test-account note, so it always gets the button.
          fresh={
            allowed.scope.userId === REVIEW_USER_ID || deletionSignInFresh(allowed.sessionCreatedAt)
          }
        />
      ) : (
        <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="delete-team">
          <p className="text-body">
            {soleOwner ? ACCOUNT_DELETION_MESSAGES.soleOwner : ACCOUNT_DELETION_MESSAGES.team}
          </p>
          <p className="text-body">
            Email <span className="font-semibold wrap-anywhere">{OPERATOR.supportEmail}</span> from
            this account&apos;s email address.
          </p>
        </Card>
      )}
    </div>
  );
}

async function Confirm({
  scope,
  fresh,
}: {
  scope: CustomerScope;
  fresh: boolean;
}): Promise<React.JSX.Element> {
  const [unredeemed, account] = await Promise.all([
    ownUnredeemedRewards(scope),
    ownAccountEmail(scope),
  ]);
  const total = unredeemed.reduce((n, s) => n + s.count, 0);
  return (
    <>
      <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="delete-unredeemed">
        <h2 className="text-h3">Your unredeemed rewards</h2>
        {total === 0 ? (
          <p className="text-body">You have no unredeemed rewards.</p>
        ) : (
          <>
            <p className="text-body">
              {total === 1
                ? "You have 1 reward you haven't used yet. It will be lost:"
                : `You have ${String(total)} rewards you haven't used yet. They will be lost:`}
            </p>
            <ul className="text-body flex flex-col gap-1">
              {unredeemed.map((s, i) => (
                <li key={`${String(i)}-${s.shopName}`} className="flex justify-between gap-3">
                  <span className="min-w-0 wrap-break-word">{s.shopName}</span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {s.count === 1 ? "1 reward" : `${String(s.count)} rewards`}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      <Card className="flex flex-col gap-4 p-5 sm:p-6">
        <DeletionExplainer headingLevel={2} />
      </Card>
      <Suspense fallback={null}>
        <DeleteStep
          fresh={fresh}
          signInAgain={
            account ? (
              <FreshSignIn
                email={account.email}
                returnTo={DELETE_CONFIRM_PATH}
                reason={ACCOUNT_DELETION_MESSAGES.reauth}
              />
            ) : null
          }
        />
      </Suspense>
    </>
  );
}
