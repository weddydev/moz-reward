import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthCard } from "@/features/auth/AuthCard";
import { StaffSignInForm } from "@/features/auth/StaffSignInForm";
import { signedInStaffDestination } from "@/server/portal/gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Staff sign in" };

/**
 * C-05: a staff member or admin who is already signed in (with a session their portal accepts) goes to the
 * page they asked for, or their default portal (also when that page is in a portal they have no role in). Anyone else, incl. a signed-in customer (a staff account may
 * be a different one), sees the form. So does whoever has just changed a password with an emailed link (P5-14): this
 * browser may be signed in as someone else.
 */
export default async function StaffSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[]; changed?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { returnTo, changed } = await searchParams;
  const to = changed
    ? null
    : await signedInStaffDestination(typeof returnTo === "string" ? returnTo : undefined);
  if (to) redirect(to);
  return (
    <AuthCard title="Staff sign in" subtitle="For shop teams and Moz Rewards admins.">
      <Suspense fallback={<div className="skeleton h-48 rounded-2xl" />}>
        <StaffSignInForm />
      </Suspense>
    </AuthCard>
  );
}
