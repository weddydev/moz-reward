import "server-only";
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import type { PasskeyAssertion, PasskeyStepUpOptions } from "@/lib/step-up-proof";
import { authScope } from "@/server/authz/scope";
import { passkeys } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { poolFor } from "@/server/repos/_base";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { passkeyRp } from "./passkey-rp";
import { beginSecondFactor, finishSecondFactor } from "./staff-login";
import {
  STEP_UP_GRANT_SEC,
  type StepUpTarget,
  stepUpGuardError,
  stepUpTargetId,
  storeStepUpGrant,
} from "./step-up";

/**
 * Passkey step-up (P5-07 plan row 6; design check MED-8). The same grant as a TOTP step-up, earned with a passkey:
 * - the challenge is ours, in Redis, bound to this session, user, purpose and exact target, single-use (`GETDEL`,
 *   so a failed or replayed assertion burns it) and 5 minutes long;
 * - the credential is looked up by `(credentialId, userId)`: another account's passkey never counts;
 * - user verification is required; rpID and origin come from `passkeyRp()`, the plugin's own source;
 * - the signature counter is compare-and-set (`UPDATE … WHERE counter = old`), so two concurrent assertions with
 *   the same counter can't both pass; `@simplewebauthn/server` refuses any non-increase except 0 → 0 (synced
 *   passkeys keep 0);
 * - every assertion counts in the shared second-factor guard with TOTP failures; Redis down → UNAVAILABLE.
 */

const IDENTITY = authScope("passkey step-up: the caller's own passkeys and their counters");
const db = (): ReturnType<typeof poolFor> => poolFor(IDENTITY);

/** How long the browser prompt may stay open (the challenge itself lives `STEP_UP_GRANT_SEC`). */
const PROMPT_TIMEOUT_MS = 120_000;

export const NO_PASSKEY_MESSAGE =
  "There's no passkey on this account. Use the code from your authenticator app instead.";
export const WRONG_PASSKEY_MESSAGE = "That passkey didn't work. Please try again.";

const challengeKey = (t: StepUpTarget): string =>
  limiterKey(`stepup-pk:${t.sessionId}:${t.userId}:${stepUpTargetId(t)}:${t.purpose}`);

const wrongPasskey = (): AppError =>
  new AppError("VALIDATION", WRONG_PASSKEY_MESSAGE, { code: [WRONG_PASSKEY_MESSAGE] });

/** The first call: a fresh challenge for `target` (a later request replaces an earlier one). */
export async function passkeyStepUpOptions(target: StepUpTarget): Promise<PasskeyStepUpOptions> {
  const rows = await db()
    .select({ credentialID: passkeys.credentialID, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, target.userId));
  if (rows.length === 0) throw new AppError("FORBIDDEN", NO_PASSKEY_MESSAGE);
  const rp = passkeyRp();
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: rp.userVerification,
    timeout: PROMPT_TIMEOUT_MS,
    allowCredentials: rows.map((r) => ({
      id: r.credentialID,
      ...(r.transports
        ? { transports: r.transports.split(",") as AuthenticatorTransportFuture[] }
        : {}),
    })),
  });
  try {
    await limiterRedis().set(challengeKey(target), options.challenge, "EX", STEP_UP_GRANT_SEC);
  } catch (err) {
    log().warn({ err }, "passkey step-up challenge not stored: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
  return {
    passkeyOptions: {
      challenge: options.challenge,
      rpId: rp.rpID,
      userVerification: rp.userVerification,
      timeout: PROMPT_TIMEOUT_MS,
      allowCredentials: (options.allowCredentials ?? []).map((c) => ({
        id: c.id,
        type: "public-key" as const,
        ...(c.transports ? { transports: [...c.transports] } : {}),
      })),
    },
  };
}

type AuthenticatorTransportFuture = NonNullable<
  NonNullable<
    Parameters<typeof generateAuthenticationOptions>[0]["allowCredentials"]
  >[number]["transports"]
>[number];

/** Uses up the challenge (null = none, expired or already used). */
async function takeChallenge(target: StepUpTarget): Promise<string | null> {
  try {
    return await limiterRedis().getdel(challengeKey(target));
  } catch (err) {
    log().warn({ err }, "passkey step-up refused: redis unavailable");
    throw new AppError("UNAVAILABLE");
  }
}

/** True when the assertion verifies for `target`'s user and its counter moved (compare-and-set). */
async function assertionHolds(
  target: StepUpTarget,
  assertion: PasskeyAssertion,
  expectedChallenge: string,
): Promise<boolean> {
  const [credential] = await db()
    .select({
      id: passkeys.id,
      credentialID: passkeys.credentialID,
      publicKey: passkeys.publicKey,
      counter: passkeys.counter,
      transports: passkeys.transports,
    })
    .from(passkeys)
    .where(and(eq(passkeys.credentialID, assertion.id), eq(passkeys.userId, target.userId)))
    .limit(1);
  if (!credential) return false;
  const rp = passkeyRp();
  const response: AuthenticationResponseJSON = {
    id: assertion.id,
    rawId: assertion.rawId,
    type: assertion.type,
    response: {
      clientDataJSON: assertion.response.clientDataJSON,
      authenticatorData: assertion.response.authenticatorData,
      signature: assertion.response.signature,
      ...(assertion.response.userHandle === undefined
        ? {}
        : { userHandle: assertion.response.userHandle }),
    },
    clientExtensionResults: {},
    ...(assertion.authenticatorAttachment
      ? { authenticatorAttachment: assertion.authenticatorAttachment }
      : {}),
  };
  let newCounter: number;
  try {
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: credential.credentialID,
        // The plugin stores the COSE key as standard base64 (its `base64.encode`).
        publicKey: new Uint8Array(Buffer.from(credential.publicKey, "base64")),
        counter: credential.counter,
        ...(credential.transports
          ? { transports: credential.transports.split(",") as AuthenticatorTransportFuture[] }
          : {}),
      },
    });
    if (!verification.verified) return false;
    newCounter = verification.authenticationInfo.newCounter;
  } catch (err) {
    log().info({ err: err instanceof Error ? err.message : "unknown" }, "passkey step-up refused");
    return false;
  }
  const moved = await db()
    .update(passkeys)
    .set({ counter: newCounter })
    .where(and(eq(passkeys.id, credential.id), eq(passkeys.counter, credential.counter)))
    .returning({ id: passkeys.id });
  return moved.length === 1;
}

/**
 * The second call: checks the assertion and, when it holds, stores the grant for `target`. Throws AppError:
 * VALIDATION (no or used challenge, unknown credential, bad signature, no user verification, counter regression or
 * a lost compare-and-set; each counted as a failure), RATE_LIMITED / UNAVAILABLE from the guard or Redis.
 */
export async function stepUpWithPasskey(input: {
  target: StepUpTarget;
  assertion: PasskeyAssertion;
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
  if (!reservation) throw new Error("passkey step-up: the second-factor guard gave no reservation");

  let outcome: "failed" | "succeeded" | "aborted" = "aborted";
  try {
    const challenge = await takeChallenge(target);
    if (challenge === null || !(await assertionHolds(target, input.assertion, challenge))) {
      outcome = "failed";
      throw wrongPasskey();
    }
    await storeStepUpGrant(target);
    outcome = "succeeded";
  } finally {
    await finishSecondFactor({ userId: target.userId, ip: input.ip, reservation, outcome });
  }
}
