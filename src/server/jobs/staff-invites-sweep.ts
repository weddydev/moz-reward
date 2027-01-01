import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import {
  clearClosedInviteAddresses,
  readSweepCandidates,
  sweepInviteCredential,
} from "@/server/repos/staff";

const SWEEP_BATCH = 100;

/**
 * `scheduled:staff-invites-sweep` (hourly; P2-04 design check MEDIUM 4). An invite that gave an account its password
 * and then ended unaccepted (revoked, or past its 7 days) would leave that account half-staff: a customer could no
 * longer sign in by email link or Google (a password makes an account privileged). For each such invite, once
 * nothing still needs the password (no team row at any shop, no admin row, no other open invite), the password,
 * authenticator and passkeys are removed and the account's sessions end. An invite waits while another one is open for
 * the account; otherwise it is looked at once.
 * P2-15 (design check MEDIUM 5): admin invites too, with one "still needed" check over both invite tables and both
 * teams (repos/staff.ts `sweepInviteCredential`); an admin invite's removal is audited `admin.invite_credential_swept`.
 * Then team and admin invites that ended over 30 days ago lose the address they were sent to (COMPLIANCE §2.6), after the
 * credentials: those are found by address. One account whose clean-up fails stops neither the others nor the addresses:
 * the job fails at the end, so it is retried and seen.
 */
export async function sweepStaffInvites(
  scope: SystemScope,
): Promise<{ removed: number; kept: number; cleared: number }> {
  let removed = 0;
  let kept = 0;
  const failures: unknown[] = [];
  for (;;) {
    const due = await readSweepCandidates(scope, SWEEP_BATCH);
    for (const c of due) {
      try {
        if (await sweepInviteCredential(scope, c)) removed += 1;
        else kept += 1;
      } catch (err) {
        failures.push(err);
      }
    }
    // A failed one is due again at once, so the next batch waits for the retry.
    if (failures.length > 0 || due.length < SWEEP_BATCH) break;
  }
  let cleared = 0;
  for (;;) {
    const n = await clearClosedInviteAddresses(scope, SWEEP_BATCH);
    cleared += n;
    if (n < SWEEP_BATCH) break;
  }
  if (failures.length > 0) throw failures[0];
  return { removed, kept, cleared };
}
