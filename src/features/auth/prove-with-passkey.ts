import type { PasskeyStepUpOptions, StepUpProof } from "@/lib/step-up-proof";
import type { ActionResult } from "@/server/actionTemplate";

/*
 * The passkey step-up prompt (P5-07 plan row 6; C-118), apart from the provider and hooks in `passkey-step-up.tsx`
 * so pages without a step-up dialog don't ship it. `@simplewebauthn/browser` (~17 KB gzip) is imported only when a
 * prompt starts (P5-08 initial-JS ceilings, `client-bundle.guard.test.ts`).
 */

export const PASSKEY_CANCELLED_MESSAGE =
  "The passkey check was cancelled. Try again, or use your authenticator code.";

const isOptions = (data: unknown): data is PasskeyStepUpOptions =>
  typeof data === "object" && data !== null && "passkeyOptions" in data;

/**
 * Runs the two calls: options, the browser's passkey prompt, then the assertion. A prompt the user closes (or the
 * browser refuses) answers VALIDATION with a plain message on the `code` field, never an unhandled rejection.
 * Network failures of the calls themselves are thrown, as from any action.
 */
export async function proveWithPasskey<T>(
  call: (proof: StepUpProof) => Promise<ActionResult<T | PasskeyStepUpOptions>>,
): Promise<ActionResult<T | PasskeyStepUpOptions>> {
  const first = await call({ passkey: "options" });
  if (!first.ok || !isOptions(first.data)) return first;
  let assertion;
  try {
    const { startAuthentication } = await import("@simplewebauthn/browser");
    assertion = await startAuthentication({ optionsJSON: first.data.passkeyOptions });
  } catch {
    return {
      ok: false,
      error: {
        code: "VALIDATION",
        message: PASSKEY_CANCELLED_MESSAGE,
        fieldErrors: { code: [PASSKEY_CANCELLED_MESSAGE] },
      },
    };
  }
  const { clientExtensionResults: _ignored, ...rest } = assertion;
  return call({ passkey: rest });
}
