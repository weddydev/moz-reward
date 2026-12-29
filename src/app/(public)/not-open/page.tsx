import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { AuthCard, primaryButtonClass, secondaryButtonClass } from "@/features/auth/AuthCard";
import { safeReturnTo } from "@/lib/return-to";
import { siteIsPrivate } from "@/server/security/site-access";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Open by invitation",
  robots: { index: false, follow: false },
};

/**
 * W3: where a signed-out visitor lands while production is private, whatever shop, offer or tag the address named (it
 * never says whether one exists). The sign-in link carries the way back, so an invited person who scanned a code goes
 * on from there. A 404 while the site is open.
 */
export default async function NotOpenPage({
  searchParams,
}: PageProps<"/not-open">): Promise<React.JSX.Element> {
  await connection(); // the setting is run-time config, not build-time
  if (!siteIsPrivate()) notFound();
  const raw = (await searchParams).returnTo;
  const returnTo = safeReturnTo(typeof raw === "string" ? raw : null);
  return (
    <AuthCard
      title="Moz Rewards is open by invitation for now"
      subtitle="If you've been invited, sign in to carry on. Everyone else is welcome when we open."
    >
      <Link
        href={`/sign-in?returnTo=${encodeURIComponent(returnTo)}`}
        className={primaryButtonClass}
      >
        Sign in
      </Link>
      <Link href="/" className={secondaryButtonClass}>
        Back to home
      </Link>
    </AuthCard>
  );
}
