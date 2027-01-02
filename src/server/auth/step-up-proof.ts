import "server-only";
import type { PasskeyStepUpOptions, StepUpProof } from "@/lib/step-up-proof";
import { AppError, isAppError } from "@/server/errors";
import { limitOrThrow, userKey } from "@/server/security/rate-limit";
import { passkeyStepUpOptions, stepUpWithPasskey } from "./passkey-step-up";
import { NO_AUTHENTICATOR_MESSAGE, type StepUpTarget, stepUpWithTotp } from "./step-up";

/**
 * SECURITY §6: confirmations per person and purpose, for a code and for both passkey calls. Wrong codes back off well
 * before this (the shared second-factor guard), so someone who mistypes never meets it.
 */
const STEP_UP_LIMIT = { max: 20, windowSec: 60, onError: "closed" } as const;

/**
 * Every step-up action's one call (P5-07 plan row 6: passkey step-up for **every** purpose, design check MED-8).
 * - `{ code }` → TOTP check; `{ confirmed: true }` when the grant is stored.
 * - `{ passkey: "options" }` → `{ passkeyOptions }`: a challenge bound to this session, purpose and exact target.
 * - `{ passkey: assertion }` → the assertion is checked against that challenge; `{ confirmed: true }`.
 * Errors are the verifiers' own (VALIDATION, FORBIDDEN, RATE_LIMITED, UNAVAILABLE). `noAuthenticator` replaces the
 * TOTP verifier's "no authenticator" message (which names no task) with the page's own wording, still FORBIDDEN.
 */
export async function stepUp(input: {
  target: StepUpTarget;
  proof: StepUpProof;
  ip: string;
  noAuthenticator?: string;
  now?: number;
}): Promise<{ confirmed: true } | PasskeyStepUpOptions> {
  const { target, proof, ip, noAuthenticator } = input;
  const now = input.now === undefined ? {} : { now: input.now };
  await limitOrThrow({
    key: userKey(`step-up:${target.purpose}`, target.userId),
    ...STEP_UP_LIMIT,
    ...now,
  });
  if ("code" in proof) {
    try {
      await stepUpWithTotp({ target, code: proof.code, ip, ...now });
    } catch (err) {
      if (noAuthenticator && isAppError(err) && err.message === NO_AUTHENTICATOR_MESSAGE) {
        throw new AppError("FORBIDDEN", noAuthenticator);
      }
      throw err;
    }
    return { confirmed: true };
  }
  if (proof.passkey === "options") return passkeyStepUpOptions(target);
  await stepUpWithPasskey({ target, assertion: proof.passkey, ip, ...now });
  return { confirmed: true };
}
