import "server-only";
import type { PasskeyStepUpOptions, StepUpProof } from "@/lib/step-up-proof";
import { passkeyStepUpOptions, stepUpWithPasskey } from "./passkey-step-up";
import { type StepUpTarget, stepUpWithTotp } from "./step-up";

/**
 * Every step-up action's one call (P5-07 plan row 6: passkey step-up for **every** purpose, design check MED-8).
 * - `{ code }` → TOTP check; `{ confirmed: true }` when the grant is stored.
 * - `{ passkey: "options" }` → `{ passkeyOptions }`: a challenge bound to this session, purpose and exact target.
 * - `{ passkey: assertion }` → the assertion is checked against that challenge; `{ confirmed: true }`.
 * Errors are the verifiers' own (VALIDATION, FORBIDDEN, RATE_LIMITED, UNAVAILABLE).
 */
export async function stepUp(input: {
  target: StepUpTarget;
  proof: StepUpProof;
  ip: string;
  now?: number;
}): Promise<{ confirmed: true } | PasskeyStepUpOptions> {
  const { target, proof, ip } = input;
  const now = input.now === undefined ? {} : { now: input.now };
  if ("code" in proof) {
    await stepUpWithTotp({ target, code: proof.code, ip, ...now });
    return { confirmed: true };
  }
  if (proof.passkey === "options") return passkeyStepUpOptions(target);
  await stepUpWithPasskey({ target, assertion: proof.passkey, ip, ...now });
  return { confirmed: true };
}
