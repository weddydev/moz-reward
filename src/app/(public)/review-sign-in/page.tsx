import { notFound } from "next/navigation";
import { connection } from "next/server";
import { AuthCard } from "@/features/auth/AuthCard";
import { ReviewSignInForm } from "@/features/auth/ReviewSignInForm";
import { reviewAccessOpen } from "@/server/auth/review-access";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "App review sign in",
  robots: { index: false, follow: false },
};

/**
 * W7 (C-327, `docs/plans/review-account.md` W1, W2, W5): where Google Play's reviewers sign in to the one test account.
 * A 404 unless an admin owner has switched it on. Nothing links here, and robots.txt doesn't name it either (that file
 * is public); the proxy sends `X-Robots-Tag: noindex`. It has no portal gate, so it also opens while the site is private.
 */
export default async function ReviewSignInPage(): Promise<React.JSX.Element> {
  await connection(); // the switch is read per request
  if (!(await reviewAccessOpen())) notFound();
  return (
    <AuthCard
      title="App review sign in"
      subtitle="For app store reviewers only. Use the email and the review code you were given."
    >
      <ReviewSignInForm />
    </AuthCard>
  );
}
