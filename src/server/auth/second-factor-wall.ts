import "server-only";
import { authScope } from "@/server/authz/scope";
import { deleteSessionById } from "@/server/repos/sessions";
import { factorState } from "@/server/repos/staff";
import { inviteTokenFromCookieHeader } from "./invite-cookie";
import { holdsReenrolLink } from "./invite-enrolment";

/**
 * P5-14 fu-A-mfareset, rule 4: after a two-step reset the password alone opens nothing. An active team member with no
 * confirmed second factor (no authenticator that is on and verified, no passkey) gets a session only in the browser
 * that holds their own open `reenrol` link, and that session is never an MFA one. Anything that can't be read throws,
 * so no session is made. Members with a factor, admins, invitees and customers are not affected.
 */
const SCOPE = authScope("identity: does this account's sign-in still rest on a second factor");

export type SessionWall = "open" | "link" | "refused";

/** Whether a session may be created now. `trusted`: an in-process call of the test environment (no request). */
export async function sessionWall(
  userId: string,
  headers: Headers | null,
  opts: { trusted: boolean },
): Promise<SessionWall> {
  const state = await factorState(SCOPE, userId);
  if (state.confirmed || !state.onTeam || opts.trusted) return "open";
  const token = inviteTokenFromCookieHeader(headers?.get("cookie") ?? null);
  return (await holdsReenrolLink(token, userId)) ? "link" : "refused";
}

/**
 * The same question once the session row is committed. Both resets lock the users row before they delete, and inserting
 * a session needs that row (its foreign key): so a session is either committed first and deleted by the reset, or
 * inserted after the reset committed, and then this read sees the factor gone. An MFA session always needs a confirmed
 * factor, whoever it is for (admins too). False: the session has been deleted.
 */
export async function sessionStillAllowed(
  session: { id: string; userId: string; mfaVerified: boolean },
  headers: Headers | null,
  opts: { trusted: boolean },
): Promise<boolean> {
  const lostFactor = session.mfaVerified && !(await factorState(SCOPE, session.userId)).confirmed;
  if (!lostFactor && (await sessionWall(session.userId, headers, opts)) !== "refused") return true;
  await deleteSessionById(SCOPE, session.id);
  return false;
}

/** Rule 4: an active team member whose factor is gone changes no password until they have enrolled a new one. */
export async function passwordChangeBlocked(userId: string): Promise<boolean> {
  const state = await factorState(SCOPE, userId);
  return state.onTeam && !state.confirmed;
}

/** Whether the account has a second factor that is on and proven (a flag alone is not one). */
export async function hasConfirmedFactor(userId: string): Promise<boolean> {
  return (await factorState(SCOPE, userId)).confirmed;
}
