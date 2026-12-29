import Link from "next/link";
import { AuthCard, primaryButtonClass, secondaryButtonClass } from "@/features/auth/AuthCard";
import { SIGN_IN_REFUSAL_CODES } from "@/lib/customer-admin";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Link expired" };

/**
 * Where a used, expired or invalid sign-in link lands (P0-06). Better Auth adds `?error=<code>`. The copy
 * never says whether an account exists. `BLOCKED` (P2-13 plan §3) comes only after the link was really used, so
 * only the inbox's owner learns their account is blocked.
 */
export default async function LinkExpiredPage({
  searchParams,
}: PageProps<"/sign-in/link-expired">): Promise<React.JSX.Element> {
  const error = (await searchParams).error;
  const staffOnly = error === "FORBIDDEN";
  if (error === "BLOCKED") {
    return (
      <AuthCard
        title="This account is blocked"
        subtitle="You can't sign in at the moment. Contact Moz Rewards support for help."
      >
        <Link href="/" className={primaryButtonClass}>
          Back to home
        </Link>
      </AuthCard>
    );
  }
  if (error === "DELETING") {
    // P5-01 (plan §2 [4]): the account's own deletion is under way (the same "after the link was used" rule).
    return (
      <AuthCard
        title="Your account is being deleted"
        subtitle="You asked us to delete your account, so you can't sign in to it. This usually takes a few minutes."
      >
        <Link href="/" className={primaryButtonClass}>
          Back to home
        </Link>
      </AuthCard>
    );
  }
  if (error === SIGN_IN_REFUSAL_CODES.notInvited) {
    // W3: production is private for now; only someone who used the link in their own inbox gets here.
    return (
      <AuthCard
        title="Moz Rewards is open by invitation"
        subtitle="This email address isn't on the list yet, so we haven't made an account for it."
      >
        <Link href="/" className={primaryButtonClass}>
          Back to home
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title={staffOnly ? "Use your staff sign-in" : "This link has expired"}
      subtitle={
        staffOnly
          ? "Staff and admin accounts sign in with a password and two-step verification."
          : "Sign-in links work once and expire after 15 minutes. This one has already been used or is too old."
      }
    >
      {staffOnly ? (
        <Link href="/staff/sign-in" className={primaryButtonClass}>
          Go to staff sign-in
        </Link>
      ) : (
        <>
          <Link href="/sign-in" className={primaryButtonClass}>
            Send me a new link
          </Link>
          <p className="text-ink-2 text-sm">
            Tip: if you asked for more than one link, use the newest email.
          </p>
        </>
      )}
      {staffOnly ? null : (
        <Link href="/" className={secondaryButtonClass}>
          Back to home
        </Link>
      )}
    </AuthCard>
  );
}
