import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import type { PasskeyStepUpOptions, StepUpProof } from "@/lib/step-up-proof";
import type { ActionResult } from "@/server/actionTemplate";
import { networkErrorMessage } from "./network";

/*
 * The passkey step-up prompt (P5-07 plan row 6; C-118), apart from the provider and hooks in `passkey-step-up.tsx`
 * so pages without a step-up dialog don't ship it. `@simplewebauthn/browser` (~17 KB gzip) is imported only when a
 * prompt starts (P5-08 initial-JS ceilings, `client-bundle.guard.test.ts`).
 */

export const PASSKEY_CANCELLED_MESSAGE =
  "The passkey check was cancelled. Try again, or use your authenticator code.";

const isOptions = (data: unknown): data is PasskeyStepUpOptions =>
  typeof data === "object" && data !== null && "passkeyOptions" in data;

/** No proof was made: the reason, on the `code` field. */
const noProof = (message: string): ActionResult<never> => ({
  ok: false,
  error: { code: "VALIDATION", message, fieldErrors: { code: [message] } },
});

/**
 * Runs the two calls: options, the browser's passkey prompt, then the assertion. A prompt the user closes (or the
 * browser refuses) answers VALIDATION with a plain message on the `code` field, never an unhandled rejection; so does
 * a prompt whose code couldn't be fetched (offline, a deploy replaced it: KI-384), in the network's words.
 * Network failures of the calls themselves are thrown, as from any action.
 */
export async function proveWithPasskey<T>(
  call: (proof: StepUpProof) => Promise<ActionResult<T | PasskeyStepUpOptions>>,
): Promise<ActionResult<T | PasskeyStepUpOptions>> {
  const first = await call({ passkey: "options" });
  if (!first.ok || !isOptions(first.data)) return first;
  let startAuthentication;
  try {
    ({ startAuthentication } = await import("@simplewebauthn/browser"));
  } catch (err) {
    reportUnlessChunkLoad(err);
    return noProof(networkErrorMessage());
  }
  let assertion;
  try {
    assertion = await startAuthentication({ optionsJSON: first.data.passkeyOptions });
  } catch {
    return noProof(PASSKEY_CANCELLED_MESSAGE);
  }
  const { clientExtensionResults: _ignored, ...rest } = assertion;
  return call({ passkey: rest });
}
