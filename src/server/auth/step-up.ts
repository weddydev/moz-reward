import "server-only";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { authScope } from "@/server/authz/scope";
import { twoFactors } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { poolFor } from "@/server/repos/_base";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { getAuth } from "./auth";
import { beginSecondFactor, finishSecondFactor } from "./staff-login";
import { base32Decode, matchTotpStep, TOTP_PERIOD_SEC, TOTP_WINDOW } from "./totp";

/**
 * Step-up re-authentication for sensitive shop actions (P2-03 customer export; SECURITY §2 "re-auth"; design
 * check 29 Nov 2026 in the P2-03 brief). The signed-in owner types a current code from their authenticator app;
 * a correct code buys one single-use grant for one purpose in one shop, bound to this session, for 5 minutes.
 *
 * Why our own verifier and not the library's `/two-factor/verify-totp`: with a session the library counts no
 * failures and, on an unverified enrolment, would finish it. Ours:
 * - decrypts `two_factors.secret` exactly as the library does (`symmetricDecrypt` with the auth context's
 *   `secretConfig`, the `base32:` prefix for imported secrets), and checks RFC 6238 with the plugin's defaults
 *   (HMAC-SHA1, 6 digits, 30 s, one step either side) — a contract test pins that a library code passes here;
 * - accepts a verified enrolment only, and TOTP only (no backup codes: they are for losing the device);
 * - counts every attempt in the shared second-factor guard (`beginSecondFactor`: 10 per 15 min per IP, per user
 *   a backoff after 5 failures), so step-up adds no fresh guesses beside sign-in;
 * - refuses a code whose time step was already used for a step-up by this user (replay).
 * Redis unavailable → UNAVAILABLE (fail closed), as at sign-in.
 */

export const STEP_UP_PURPOSES = [
  "customer-export",
  "staff-role",
  "staff-reveal",
  "shop-activate",
  "owner-invite",
  "shop-close",
  "credit-note",
  "customer-recovery",
  "customer-erase",
  "admin-invite",
  "admin-role",
  "admin-remove",
  "admin-2fa-reset",
  "staff-2fa-reset",
  "admin-password-reset",
  "audit-export",
  "award-cap",
  "fraud-reverse",
  "fraud-staff-suspend",
  "broadcast",
  "jobs-discard",
  "jobs-retry",
  "passkey-add",
  "passkey-remove",
] as const;
export type StepUpPurpose = (typeof STEP_UP_PURPOSES)[number];

/** How long a grant lasts. */
export const STEP_UP_GRANT_SEC = 5 * 60;

/** A used step is remembered past the whole window it could be accepted in. */
const USED_STEP_SEC = (2 * TOTP_WINDOW + 2) * TOTP_PERIOD_SEC;
const BASE32_PREFIX = "base32:";

const IDENTITY = authScope("step-up: read the caller's own TOTP enrolment to check a code");

/**
 * What a grant is for: a shop purpose in one shop, or (P2-09, DECISIONS 2 Dec "P2-09 design" Q1) an admin's
 * activation of one application, which grants a shop owner role as a P2-04 owner invite does.
 */
export type ShopStepUpTarget = {
  sessionId: string;
  userId: string;
  shopId: string;
  purpose: "customer-export" | "staff-role" | "staff-reveal";
};
export type ActivationStepUpTarget = {
  sessionId: string;
  userId: string;
  applicationId: string;
  purpose: "shop-activate";
};
/** P5-14: an admin owner/support's re-send of the owner invite of the shop one application became (it grants that role). */
export type OwnerInviteStepUpTarget = {
  sessionId: string;
  userId: string;
  applicationId: string;
  purpose: "owner-invite";
};
/** P2-12 [19]: an admin owner's closure of one shop (terminal), bound to that shop's id. */
export type ShopCloseStepUpTarget = {
  sessionId: string;
  userId: string;
  shopId: string;
  purpose: "shop-close";
};
/** P2-12 [15] (C-133): an admin owner/finance's credit note against one invoice, bound to that invoice's id. */
export type CreditNoteStepUpTarget = {
  sessionId: string;
  userId: string;
  invoiceId: string;
  purpose: "credit-note";
};
/** P2-13 [7]: the second admin's approval of one account recovery, bound to that request's id. */
export type RecoveryStepUpTarget = {
  sessionId: string;
  userId: string;
  recoveryId: string;
  purpose: "customer-recovery";
};
/** P2-13 [21]: an admin owner's "Erase now" of one customer account, bound to that account's user id. */
export type EraseStepUpTarget = {
  sessionId: string;
  userId: string;
  customerId: string;
  purpose: "customer-erase";
};
/**
 * P2-15 (plan §1, design check MEDIUM 3): an admin owner's team change, one purpose per action, bound to its target
 * including the role (`teamTarget` from `src/lib/admin-team.ts`: `invite:<email key>:<role>`, `resend:<invite id>`,
 * `role:<user id>:<role>`, `remove:<user id>`, `2fa-reset:<user id>`).
 */
export type AdminTeamStepUpTarget = {
  sessionId: string;
  userId: string;
  teamTarget: string;
  purpose: "admin-invite" | "admin-role" | "admin-remove" | "admin-2fa-reset";
};
/**
 * P2-15 (plan §3, design check MEDIUM 2): an admin owner's audit log CSV export, bound to the SHA-256 of the canonical
 * filter string (`canonicalAuditFilters`), so a grant for one set of filters can't export another.
 */
export type AuditExportStepUpTarget = {
  sessionId: string;
  userId: string;
  filtersHash: string;
  purpose: "audit-export";
};
/**
 * P2-15 (plan §5, design check LOW 1): an admin owner's change of the platform award cap, a money control, bound to
 * the exact new values (`awardCapTarget` from `src/lib/award-cap.ts`: `award-cap:<pence>:<gold>`).
 */
export type AwardCapStepUpTarget = {
  sessionId: string;
  userId: string;
  capTarget: string;
  purpose: "award-cap";
};
/**
 * P4-08 (plan §4): an admin owner/support's reversal of a flagged award or suspension of a flagged team member, bound
 * to that flag's id (the action reads every other target from the flag row, design check M7).
 */
export type FraudFlagStepUpTarget = {
  sessionId: string;
  userId: string;
  flagId: string;
  purpose: "fraud-reverse" | "fraud-staff-suspend";
};
/**
 * P4-09 (plan §2 decision 10, design check SHOULD 8): an admin owner's broadcast to every active shop's team, bound to
 * the exact content (`broadcastHash` from `src/lib/broadcast-hash.ts`: sha-256 of the normalised title, body, send
 * time and banner days), so a grant for one text can't send another.
 */
export type BroadcastStepUpTarget = {
  sessionId: string;
  userId: string;
  broadcastHash: string;
  purpose: "broadcast";
};
/**
 * fix-qa-1212 M7 (S7): an admin owner's bulk discard of file-job dead letters like one example, bound to the example's
 * id, the count the owner was shown and the time of that count (`discardLikeTarget`), so a grant for 3 jobs can't
 * discard 300, nor jobs that failed after the count was shown.
 */
export type DiscardLikeStepUpTarget = {
  sessionId: string;
  userId: string;
  discardTarget: string;
  purpose: "jobs-discard";
};
/** P5-14: an admin owner's retry of a failed mail job that makes a new account link, bound to that failed job's id. */
export type JobRetryStepUpTarget = {
  sessionId: string;
  userId: string;
  retryJobId: string;
  purpose: "jobs-retry";
};
/**
 * P5-07 (plan row 6, design check HIGH-3): adding or removing one's own passkey, bound to `add:<user id>` or
 * `remove:<passkey id>` (TOTP or an existing passkey; an owner's last passkey is never removed).
 */
export type PasskeyStepUpTarget = {
  sessionId: string;
  userId: string;
  passkeyTarget: string;
  purpose: "passkey-add" | "passkey-remove";
};
/**
 * P5-14 (docs/plans/fu-A-mfareset.md rule 1): an admin owner's two-step reset of a shop owner or staff member, bound to
 * that person at that shop (`staffResetTarget` from `src/lib/staff-second-factor.ts`).
 */
export type StaffResetStepUpTarget = {
  sessionId: string;
  userId: string;
  staffResetTarget: string;
  purpose: "staff-2fa-reset";
};
/** P5-14 (docs/plans/fu-A-pwreset.md rule 1): an admin owner's password link, bound to the person it goes to. */
export type PasswordLinkStepUpTarget = {
  sessionId: string;
  userId: string;
  passwordLinkFor: string;
  purpose: "admin-password-reset";
};
export type StepUpTarget =
  | PasswordLinkStepUpTarget
  | StaffResetStepUpTarget
  | PasskeyStepUpTarget
  | AdminTeamStepUpTarget
  | DiscardLikeStepUpTarget
  | JobRetryStepUpTarget
  | BroadcastStepUpTarget
  | FraudFlagStepUpTarget
  | AwardCapStepUpTarget
  | AuditExportStepUpTarget
  | ShopStepUpTarget
  | ActivationStepUpTarget
  | OwnerInviteStepUpTarget
  | ShopCloseStepUpTarget
  | CreditNoteStepUpTarget
  | RecoveryStepUpTarget
  | EraseStepUpTarget;

/**
 * The one id a grant is bound to (each purpose names its own kind of id, so two kinds never share a key). Exported
 * for its unit test only.
 */
export const stepUpTargetId = (t: StepUpTarget): string =>
  "passwordLinkFor" in t
    ? `password-link:${t.passwordLinkFor}`
    : "staffResetTarget" in t
      ? `staff-reset:${t.staffResetTarget}`
      : "passkeyTarget" in t
        ? `passkey:${t.passkeyTarget}`
        : "discardTarget" in t
          ? `discard:${t.discardTarget}`
          : "retryJobId" in t
            ? `retry:${t.retryJobId}`
            : "broadcastHash" in t
              ? `broadcast:${t.broadcastHash}`
              : "flagId" in t
                ? `flag:${t.flagId}`
                : "teamTarget" in t
                  ? t.teamTarget
                  : "capTarget" in t
                    ? t.capTarget
                    : "filtersHash" in t
                      ? `export:${t.filtersHash}`
                      : "shopId" in t
                        ? t.shopId
                        : "applicationId" in t
                          ? t.applicationId
                          : "recoveryId" in t
                            ? t.recoveryId
                            : "customerId" in t
                              ? t.customerId
                              : t.invoiceId;

const grantKey = (t: StepUpTarget): string =>
  limiterKey(`stepup:${t.sessionId}:${t.userId}:${stepUpTargetId(t)}:${t.purpose}`);
const usedStepKey = (userId: string, step: number): string =>
  limiterKey(`stepup-step:${userId}:${String(step)}`);

/** The decrypted secret's key bytes, as the library hands them to its OTP helper (UTF-8, or base32-decoded). */
export async function totpKeyFromStored(stored: string): Promise<Buffer> {
  const secretConfig = (await getAuth().$context).secretConfig;
  const secret = await symmetricDecrypt({ key: secretConfig, data: stored });
  return secret.startsWith(BASE32_PREFIX)
    ? base32Decode(secret.slice(BASE32_PREFIX.length))
    : Buffer.from(secret, "utf8");
}

/** The user's verified TOTP enrolment's stored secret, or null (none, unverified, or passkey-only). */
async function verifiedTotpSecret(userId: string): Promise<string | null> {
  const [row] = await poolFor(IDENTITY)
    .select({ secret: twoFactors.secret, verified: twoFactors.verified })
    .from(twoFactors)
    .where(eq(twoFactors.userId, userId))
    .limit(1);
  return row?.verified === true ? row.secret : null;
}

export const NO_AUTHENTICATOR_MESSAGE =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";
export const WRONG_CODE_MESSAGE =
  "That code didn't work. Please check your authenticator app and try again.";

/** Redis said no: the second-factor guard's 429/503 turned into the app's error model. */
export function stepUpGuardError(failure: {
  status: number;
  message: string;
  retryAfterSec?: number;
}): AppError {
  return failure.status === 503
    ? new AppError("UNAVAILABLE")
    : new AppError(
        "RATE_LIMITED",
        failure.message,
        undefined,
        failure.retryAfterSec === undefined ? {} : { retryAfterSec: failure.retryAfterSec },
      );
}

/**
 * Checks `code` for the signed-in user and, when right, stores a grant for `target`. Throws AppError:
 * FORBIDDEN (no verified authenticator), VALIDATION (wrong, malformed or replayed code; counted as a failure),
 * RATE_LIMITED / UNAVAILABLE from the guard.
 */
export async function stepUpWithTotp(input: {
  target: StepUpTarget;
  code: string;
  ip: string;
  now?: number;
}): Promise<void> {
  const { target } = input;
  const guard = await beginSecondFactor({
    ip: input.ip,
    userId: target.userId,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if (!guard.ok) throw stepUpGuardError(guard);
  const reservation = guard.reservation;
  if (!reservation) throw new Error("step-up: the second-factor guard gave no reservation");

  let outcome: "failed" | "succeeded" | "aborted" = "aborted";
  try {
    const stored = await verifiedTotpSecret(target.userId);
    if (!stored) throw new AppError("FORBIDDEN", NO_AUTHENTICATOR_MESSAGE);
    const step = matchTotpStep(
      await totpKeyFromStored(stored),
      input.code.trim(),
      input.now ?? Date.now(),
    );
    if (step === null) {
      outcome = "failed";
      throw new AppError("VALIDATION", WRONG_CODE_MESSAGE, { code: [WRONG_CODE_MESSAGE] });
    }
    const redis = limiterRedis();
    let fresh: boolean;
    try {
      fresh =
        (await redis.set(usedStepKey(target.userId, step), "1", "EX", USED_STEP_SEC, "NX")) ===
        "OK";
    } catch (err) {
      log().warn({ err }, "step-up refused: redis unavailable");
      throw new AppError("UNAVAILABLE");
    }
    if (!fresh) {
      // The same code twice: someone who saw it, or a double submit. Counted like a wrong code.
      outcome = "failed";
      throw new AppError("VALIDATION", WRONG_CODE_MESSAGE, { code: [WRONG_CODE_MESSAGE] });
    }
    await storeStepUpGrant(target);
    outcome = "succeeded";
  } finally {
    await finishSecondFactor({ userId: target.userId, ip: input.ip, reservation, outcome });
  }
}

/** Stores the grant for `target` (after a verified code; tests call it to stand in for one). */
export async function storeStepUpGrant(target: StepUpTarget): Promise<void> {
  try {
    await limiterRedis().set(grantKey(target), "1", "EX", STEP_UP_GRANT_SEC);
  } catch (err) {
    log().warn({ err }, "step-up grant not stored: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
}

/**
 * Whether a grant for `target` is waiting, without using it up or changing how long it lasts (P5-14). It never
 * authorises anything: another call may use the grant up a moment later. It only lets a caller refuse a try without a
 * code before counting a limit; the action itself still needs `consumeStepUp`. Redis unavailable → UNAVAILABLE.
 */
export async function hasStepUp(target: StepUpTarget): Promise<boolean> {
  try {
    return (await limiterRedis().exists(grantKey(target))) === 1;
  } catch (err) {
    log().warn({ err }, "step-up grant look failed: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
}

/**
 * Uses up the grant for `target` (GETDEL: a second use finds none). False = no grant (never given, expired,
 * used, or another session's). Redis unavailable → UNAVAILABLE (never treated as granted).
 */
export async function consumeStepUp(target: StepUpTarget): Promise<boolean> {
  try {
    return (await limiterRedis().getdel(grantKey(target))) !== null;
  } catch (err) {
    log().warn({ err }, "step-up grant check failed: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
}

/**
 * A TOTP code that just signed the user in can't then be replayed once for a step-up (P2-03 security review LOW,
 * owned by P2-04): the sign-in hook marks its time step as used, exactly as a step-up does. Best effort: Redis
 * down or no verified secret → nothing marked (the step-up itself still fails closed without Redis).
 */
export async function rememberSignInStep(
  userId: string,
  code: string,
  now: number = Date.now(),
): Promise<void> {
  try {
    const stored = await verifiedTotpSecret(userId);
    if (!stored) return;
    const step = matchTotpStep(await totpKeyFromStored(stored), code.trim(), now);
    if (step === null) return;
    await limiterRedis().set(usedStepKey(userId, step), "1", "EX", USED_STEP_SEC, "NX");
  } catch (err) {
    log().warn({ err }, "sign-in TOTP step not remembered");
  }
}
