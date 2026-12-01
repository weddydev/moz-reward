import { cookies, headers } from "next/headers";
import { AuthCard } from "@/features/auth/AuthCard";
import { InviteFlow } from "@/features/staff/InviteFlow";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { inviteCookie } from "@/server/auth/invite-cookie";
import { getSession } from "@/server/auth/session";
import { readInvitePage } from "@/server/auth/staff-invite";
import { isAppError } from "@/server/errors";
import { clientIp } from "@/server/security/request";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Join the team",
  robots: { index: false, follow: false },
  // Design check Q2: the token may be in this page's URL until the client moves it into the cookie.
  referrer: "no-referrer",
};

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;

/**
 * Where a staff invite email lands (P2-04). Opening it changes nothing (mail scanners GET links): it shows the
 * invite and the next step for the account behind the invited address; the client then moves the token into an
 * HttpOnly cookie and drops it from the URL. Every step re-checks the invite on the server.
 */
export default async function StaffInvitePage({
  searchParams,
}: PageProps<"/staff/invite">): Promise<React.JSX.Element> {
  const fromUrl = one((await searchParams).token);
  const tokenInUrl = isInviteTokenShaped(fromUrl) ? fromUrl : null;
  const held = (await cookies()).get(inviteCookie().name)?.value ?? null;
  const token = tokenInUrl ?? held;
  const h = await headers();
  let state: Awaited<ReturnType<typeof readInvitePage>>;
  try {
    state = await readInvitePage({ token, session: await getSession(), ip: clientIp(h) });
  } catch (err) {
    if (!isAppError(err)) throw err;
    return (
      <AuthCard title="Join the team">
        <p className="text-body" role="alert">
          {err.message}
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={state.kind === "closed" ? "Invite link expired" : "Join the team"}>
      <InviteFlow state={state} tokenInUrl={tokenInUrl} />
    </AuthCard>
  );
}
