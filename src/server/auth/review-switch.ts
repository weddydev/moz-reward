import "server-only";
import { authScope, publicScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { findFlagSetting, stopReviewAccess } from "@/server/repos/flags";
import { deleteUserSessions } from "@/server/repos/sessions";
import { securityAlert } from "@/server/security/alert";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { recordAudit } from "@/server/services/audit";
import { REVIEW_USER_ID } from "./review-account";

/**
 * W7 (C-327, `docs/plans/review-account.md` A3, A6): what happens around the review sign-in's switch: the failed tries
 * across the page (an alert at the 10th in a day, the switch off at the 100th; nobody is refused before that), and the
 * account's sessions going the moment it is switched off.
 */
export const REVIEW_FAILURES_ALERT = 10;
export const REVIEW_FAILURES_STOP = 100;
const DAY_SEC = 24 * 60 * 60;

const FLAG_READ = publicScope("the review sign-in's switch is global configuration");
const IDENTITY = authScope(
  "identity: failed review sign-ins turn the switch off, which ends the account's sessions",
);

// One step, so the count never stays without its expiry. KEYS[1]; ARGV[1] seconds, from the first failure.
const COUNT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

/**
 * One wrong code or email. The count belongs to the switch as it was last set, so turning it on again starts afresh.
 * Never throws: the try is refused either way (and with Redis down the limiter has already refused it).
 */
export async function countReviewFailure(): Promise<void> {
  try {
    const setting = await findFlagSetting(FLAG_READ, "review_access");
    if (!setting?.enabled) return;
    const key = limiterKey(`review-failures:${String(setting.updatedAt.getTime())}`);
    const failures = Number(await limiterRedis().eval(COUNT, 1, key, DAY_SEC));
    if (failures === REVIEW_FAILURES_ALERT) securityAlert("auth.review_failures", { failures });
    if (failures >= REVIEW_FAILURES_STOP && (await stopSwitch(setting.updatedAt)))
      securityAlert("auth.review_stopped", { failures });
  } catch (err) {
    log().error({ err }, "failed review sign-in not counted");
  }
}

/** Off, audited as the system, with the sessions; false when someone else had already set the switch since. */
async function stopSwitch(setAt: Date): Promise<boolean> {
  const stopped = await transaction(IDENTITY, async (tx) => {
    if (!(await stopReviewAccess(IDENTITY, setAt, tx))) return false;
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "feature_flag.set",
      entity: "feature_flag",
      entityId: "review_access",
      meta: { from: true, to: false, reason: "failed_sign_ins" },
    });
    return true;
  });
  if (stopped) await endReviewSessions();
  return stopped;
}

/** After an admin owner's change is stored. On: both developers hear of it. Off: the sessions go at once. */
export async function reviewSwitchSet(enabled: boolean, adminId: string): Promise<void> {
  if (enabled) securityAlert("auth.review_access_on", { adminId });
  else await endReviewSessions();
}

/** Every wall refuses them already while the switch is off; the health job tries again if this fails. */
async function endReviewSessions(): Promise<void> {
  await deleteUserSessions(IDENTITY, REVIEW_USER_ID).catch((err: unknown) => {
    log().error({ err }, "review sessions not deleted at switch-off");
  });
}
