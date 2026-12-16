import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Icon } from "@/components/ui/Icon";
import { OPERATOR } from "@/content/legal/operator";
import { CustomerSignInForm } from "@/features/auth/CustomerSignInForm";
import { DeletionExplainer } from "@/features/me/DeletionExplainer";
import { DELETE_CONFIRM_PATH, PRIVACY_PATH } from "@/lib/age";
import { decideAccountDeletion } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isSoleOwner } from "@/server/authz/sole-owner";
import { ACCOUNT_DELETION_MESSAGES } from "@/server/services/account-deletion";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Delete your Moz Rewards account",
  description:
    "How to delete your Moz Rewards account and what happens to your data. Works in any browser, without the app.",
};

const SIGN_IN_ELSEWHERE = `/sign-in?returnTo=${encodeURIComponent(DELETE_CONFIRM_PATH)}`;

/**
 * `/delete-account` (P5-01 plan §2 [13]; PRODUCT §17; listed in Google Play Console by P5-04): public, works in any
 * browser and in an app's WebView, with or without the Android app. Signed out: what is deleted and kept, then an
 * email sign-in link (never Google, which WebViews block) that returns to the deletion confirm; signed in as a
 * customer: straight to the confirm; a shop team or admin account: told to ask support (a shop's only owner: to transfer or close it first), nothing deleted. It never
 * reads its own query string: every way on is a constant.
 */
export default async function DeleteAccountPage(): Promise<React.JSX.Element> {
  const principal = await currentPrincipal();
  if (principal && decideAccountDeletion(principal).ok) redirect(DELETE_CONFIRM_PATH);
  const soleOwner = await isSoleOwner(principal);
  return (
    <main
      id="main"
      data-page="delete-account"
      className="mx-auto flex w-full max-w-[640px] flex-1 flex-col gap-6 px-4 pt-8 pb-[max(32px,env(safe-area-inset-bottom))] [overflow-wrap:anywhere] md:px-8 lg:pt-12"
    >
      <Link
        href="/"
        prefetch={false}
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Moz Rewards
      </Link>
      <header className="flex flex-col gap-2">
        <h1 className="text-h1">Delete your Moz Rewards account</h1>
        <p className="text-body text-ink-2">
          You can delete your account yourself, from any browser. You don&apos;t need the app.
        </p>
      </header>
      {principal ? (
        <section
          className="bg-surface-2 flex flex-col gap-2 rounded-lg p-4"
          data-testid="delete-account-team"
        >
          <p className="text-body">
            {soleOwner ? ACCOUNT_DELETION_MESSAGES.soleOwner : ACCOUNT_DELETION_MESSAGES.team}
          </p>
          <p className="text-body">
            Email <span className="font-semibold">{OPERATOR.supportEmail}</span> from this
            account&apos;s email address.
          </p>
        </section>
      ) : null}
      <DeletionExplainer headingLevel={2} />
      {principal ? null : (
        <section className="flex flex-col gap-3" data-testid="delete-account-sign-in">
          <h2 className="text-h2">Sign in to continue</h2>
          <p className="text-body">
            Enter the email address of your Moz Rewards account. We&apos;ll send you a sign-in link,
            and it brings you back here to confirm. You can still change your mind before you
            confirm.
          </p>
          <Suspense fallback={<div className="skeleton h-28 rounded-2xl" />}>
            <CustomerSignInForm googleEnabled={false} returnTo={DELETE_CONFIRM_PATH} />
          </Suspense>
          <p className="text-small text-ink-2">
            Prefer another way?{" "}
            <Link
              href={SIGN_IN_ELSEWHERE}
              prefetch={false}
              className="hit-44 font-semibold underline underline-offset-2"
            >
              Sign in another way
            </Link>
            . Your account is locked? Email{" "}
            <span className="font-semibold">{OPERATOR.supportEmail}</span>.
          </p>
        </section>
      )}
      <p className="text-small text-ink-2">
        More about your data in our{" "}
        <Link
          href={PRIVACY_PATH}
          prefetch={false}
          className="hit-44 font-semibold underline underline-offset-2"
        >
          Privacy Policy
        </Link>
        .
      </p>
    </main>
  );
}
