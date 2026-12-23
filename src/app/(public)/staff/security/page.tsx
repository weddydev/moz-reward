import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthCard } from "@/features/auth/AuthCard";
import { SignedInDevices } from "@/features/auth/SignedInDevices";
import { SignOutButton } from "@/features/auth/SignOutButton";
import { StaffPasskeys } from "@/features/auth/StaffPasskeys";
import { isPrivilegedUser } from "@/server/auth/privileged";
import { getSession } from "@/server/auth/session";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Two-step verification" };

export default async function StaffSecurityPage({
  searchParams,
}: {
  searchParams: Promise<{ passkey?: string | string[] }>;
}): Promise<React.JSX.Element> {
  // Checked before anything streams: a signed-out visitor gets a real 307, not a client-side redirect.
  const session = await getSession();
  if (!session) redirect("/staff/sign-in?returnTo=/staff/security");
  // Customers have no staff set-up to do (no password): send them to their own devices page (P0-B QA).
  if (!(await isPrivilegedUser(session.user.id))) redirect("/me/security");
  // P5-07: the admin gate sends an owner without a passkey here (PASSKEY_ENROL_PATH).
  const required = (await searchParams).passkey === "required";
  // The enrolment state leads with the passkeys; otherwise they follow the sign-out button.
  const passkeys = (
    <Suspense
      fallback={
        <div className="bg-surface-2 h-40 animate-pulse rounded-md motion-reduce:animate-none" />
      }
    >
      <StaffPasskeys required={required} />
    </Suspense>
  );
  return (
    <AuthCard title="Two-step verification">
      {session.user.twoFactorEnabled ? (
        <>
          <p className="bg-champagne rounded-md p-3">
            Two-step verification is on for{" "}
            <span className="font-semibold wrap-anywhere">{session.user.email}</span>.
          </p>
          {required ? passkeys : null}
          <SignOutButton to="/staff/sign-in" />
          {required ? null : passkeys}
          <Suspense
            fallback={
              <div className="bg-surface-2 h-48 animate-pulse rounded-md motion-reduce:animate-none" />
            }
          >
            <SignedInDevices signInPath="/staff/sign-in" />
          </Suspense>
        </>
      ) : (
        // C-07 (P2-04): two-step verification is turned on only under a staff invite, from the invite page.
        <div className="flex flex-col gap-3" data-testid="enrol-needs-invite">
          <p className="text-body">
            Two-step verification isn&apos;t on for this account yet. Open the link from your email
            to set it up. If it has expired, ask the person who invited you, or Moz Rewards, for a
            new one.
          </p>
          <SignOutButton to="/staff/sign-in" />
        </div>
      )}
    </AuthCard>
  );
}
