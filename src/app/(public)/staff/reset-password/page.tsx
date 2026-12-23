import { AuthCard } from "@/features/auth/AuthCard";
import { ResetPasswordForm } from "@/features/auth/ResetPasswordForm";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Choose a new password",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Where an emailed password link lands (P5-14). The token is in the fragment, which only the browser sees: the page is
 * the same for everyone and says nothing about the link until the form is sent.
 */
export default function ResetPasswordPage(): React.JSX.Element {
  return (
    <AuthCard title="Choose a new password">
      <ResetPasswordForm />
    </AuthCard>
  );
}
