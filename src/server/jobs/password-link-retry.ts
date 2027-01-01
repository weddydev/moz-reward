import "server-only";
import { type Job, UnrecoverableError } from "bullmq";
import { refusedOutright } from "@/server/emails/send";
import { opsAlert } from "@/server/security/alert";
import { isFinalAttempt } from "./attempts";
import { JobDeferral } from "./defer";

const MINUTE = 60_000;
/** The first long wait, the longest one, and the last try (`password_reset_token` refuses a link 2 h after its request). */
const FIRST_WAIT = 5 * MINUTE;
const LONGEST_WAIT = 40 * MINUTE;
const LAST_TRY = 115 * MINUTE;

/**
 * P5-14: a password link goes through Resend only, so when Resend refuses mail the three quick tries are not the end: the
 * job waits 5 minutes, then longer each time, until just before its 2 hours are over (then the dead letter and its
 * alert). Every try makes a new token. Only after a refusal: after a timeout the mail may have arrived.
 */
export async function mailPasswordLink(
  job: Pick<Job, "timestamp" | "attemptsMade" | "opts">,
  resetId: string,
  mail: () => Promise<"sent" | "skipped" | "late">,
  now: () => Date = () => new Date(),
): Promise<"sent" | "skipped"> {
  let outcome: Awaited<ReturnType<typeof mail>>;
  try {
    outcome = await mail();
  } catch (err) {
    if (!refusedOutright(err) || !isFinalAttempt(job, err)) throw err;
    const elapsed = Math.max(0, now().getTime() - job.timestamp);
    const wait = Math.min(Math.max(elapsed, FIRST_WAIT), LONGEST_WAIT, LAST_TRY - elapsed);
    if (wait < FIRST_WAIT) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    // Every wait: the first may start late (a queue that stood still), and alerts of a kind are deduplicated.
    opsAlert("email.password_link_delayed", { resetId, reason });
    throw new JobDeferral(new Date(now().getTime() + wait), `password link refused: ${reason}`);
  }
  // Not "done" on the System page when someone re-runs it after the 2 hours: nothing was mailed.
  if (outcome === "late")
    throw new UnrecoverableError("over 2 hours old: nothing mailed, the person has to ask again");
  return outcome;
}
