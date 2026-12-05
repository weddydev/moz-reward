import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import { readSweepCandidates, sweepInviteCredential } from "@/server/repos/staff";

const SWEEP_BATCH = 100;

/**
 * `scheduled:staff-invites-sweep` (hourly; P2-04 design check MEDIUM 4). An invite that gave an account its password
 * and then ended unaccepted (revoked, or past its 7 days) would leave that account half-staff: a customer could no
 * longer sign in by email link or Google (a password makes an account privileged). For each such invite, once
 * nothing still needs the password (no team row at any shop, no admin row, no other open invite), the password,
 * authenticator and passkeys are removed and the account's sessions end. Every invite is looked at once.
 * P2-15 (design check MEDIUM 5): admin invites too, with one "still needed" check over both invite tables and both
 * teams (repos/staff.ts `sweepInviteCredential`); an admin invite's removal is audited `admin.invite_credential_swept`.
 */
export async function sweepStaffInvites(
  scope: SystemScope,
): Promise<{ removed: number; kept: number }> {
  let removed = 0;
  let kept = 0;
  for (;;) {
    const due = await readSweepCandidates(scope, SWEEP_BATCH);
    for (const c of due) {
      if (await sweepInviteCredential(scope, c)) removed += 1;
      else kept += 1;
    }
    if (due.length < SWEEP_BATCH) break;
  }
  return { removed, kept };
}
