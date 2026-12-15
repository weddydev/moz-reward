import { z } from "zod";

/**
 * What a step-up action receives as proof (P5-07 plan row 6, MED-8): a current authenticator code, or a passkey.
 * A passkey step-up is two calls of the same action: `passkey: "options"` returns a challenge bound to this
 * session, the purpose and the exact target (the action computes the target the same way both times); the second
 * call sends the browser's assertion. Exactly one of `code` / `passkey` is given.
 *
 * Client-safe (no server imports): the step-up dialogs build these.
 */

const b64url = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/**
 * A WebAuthn assertion as `@simplewebauthn/browser`'s `startAuthentication` returns it (bounded, base64url), without
 * `clientExtensionResults`: the client drops it (no check reads it), so strict parsing refuses it (review D2 LOW-2).
 */
export const passkeyAssertion = z
  .object({
    id: b64url(1024),
    rawId: b64url(1024),
    type: z.literal("public-key"),
    response: z
      .object({
        clientDataJSON: b64url(4096),
        authenticatorData: b64url(4096),
        signature: b64url(1024),
        userHandle: b64url(512).optional(),
      })
      .strict(),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  })
  .strict();
export type PasskeyAssertion = z.infer<typeof passkeyAssertion>;

export const STEP_UP_PROOF_MESSAGE =
  "Enter the code from your authenticator app, or use a passkey.";

/** Spread into a step-up action's input object; pair it with `refineStepUpProof`. */
export const stepUpProofFields = {
  code: z.string().trim().min(6).max(12).optional(),
  passkey: z.union([z.literal("options"), passkeyAssertion]).optional(),
};

/** Exactly one proof: a code, or a passkey request / assertion. */
export function refineStepUpProof(
  value: { code?: string | undefined; passkey?: unknown },
  ctx: z.RefinementCtx,
): void {
  if ((value.code === undefined) === (value.passkey === undefined)) {
    ctx.addIssue({ code: "custom", path: ["code"], message: STEP_UP_PROOF_MESSAGE });
  }
}

export type StepUpProof = { code: string } | { passkey: "options" } | { passkey: PasskeyAssertion };

/** The proof an input carries (after `refineStepUpProof` passed). */
export function stepUpProofOf(input: {
  code?: string | undefined;
  passkey?: "options" | PasskeyAssertion | undefined;
}): StepUpProof {
  if (input.passkey !== undefined) return { passkey: input.passkey };
  return { code: input.code ?? "" };
}

/** WebAuthn transports, as `@simplewebauthn` names them. */
export type PasskeyTransport =
  "ble" | "cable" | "hybrid" | "internal" | "nfc" | "smart-card" | "usb";

/** A passkey step-up's first answer: the options for `startAuthentication`. */
export type PasskeyStepUpOptions = {
  passkeyOptions: {
    challenge: string;
    rpId: string;
    timeout?: number;
    userVerification?: "required" | "preferred" | "discouraged";
    allowCredentials?: Array<{ id: string; type: "public-key"; transports?: PasskeyTransport[] }>;
  };
};
