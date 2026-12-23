import { AuthCard } from "@/features/auth/AuthCard";
import { ForgotPasswordForm } from "@/features/auth/ForgotPasswordForm";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Forgotten your password?",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Where a shop owner or staff member asks for a password link (P5-14, docs/plans/fu-A-pwreset.md). */
export default function ForgotPasswordPage(): React.JSX.Element {
  return (
    <AuthCard title="Forgotten your password?">
      <ForgotPasswordForm />
    </AuthCard>
  );
}
