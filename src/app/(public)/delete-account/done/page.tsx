import Link from "next/link";
import { buttonClasses } from "@/components/ui/button-classes";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Your account is being deleted",
  robots: { index: false },
};

/**
 * Where the browser lands after the customer confirmed their account's deletion (P5-01 plan §2): a full page load,
 * so no signed-in page stays in memory. Static: nothing about the account is shown (it is already signed out).
 */
export default function AccountDeletedPage(): React.JSX.Element {
  return (
    <main
      id="main"
      data-page="account-deleted"
      className="mx-auto flex w-full max-w-[560px] flex-1 flex-col gap-5 px-4 pt-12 pb-[max(32px,env(safe-area-inset-bottom))] md:px-8"
    >
      <h1 className="text-h1">Your account is being deleted</h1>
      <p className="text-body">
        You&apos;ve been signed out on every device. We&apos;re deleting your account now, and it is
        finished within one month. Thank you for collecting with Moz Rewards.
      </p>
      <div>
        <Link href="/" prefetch={false} className={buttonClasses({ variant: "orbit" })}>
          Back to Moz Rewards
        </Link>
      </div>
    </main>
  );
}
