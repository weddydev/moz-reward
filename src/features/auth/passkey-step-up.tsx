"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import type { PasskeyStepUpOptions, StepUpProof } from "@/lib/step-up-proof";
import type { ActionResult } from "@/server/actionTemplate";

/*
 * Passkey step-up in the browser (P5-07 plan row 6; C-118). Every step-up action takes a proof: a code, or a passkey
 * in two calls of the same action (`passkey: "options"` → a challenge bound to this session, purpose and target;
 * then the assertion). The portal layouts say whether the signed-in account has a passkey; the dialogs offer
 * "Use a passkey" only then, and only in a browser that has WebAuthn.
 *
 * `@simplewebauthn/browser` (~17 KB gzip) is imported only when a passkey prompt starts, so the shop dashboard and
 * admin pages that offer a step-up don't ship it up front (P5-08 initial-JS budgets, `client-bundle.guard.test.ts`).
 */

const HasPasskey = createContext(false);

/** Set by the shop and admin layouts from the session's principal (`hasPasskey`). */
export function PasskeyStepUpProvider({
  hasPasskey,
  children,
}: {
  hasPasskey: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return <HasPasskey.Provider value={hasPasskey}>{children}</HasPasskey.Provider>;
}

const noSubscription = (): (() => void) => () => undefined;

/** The same check as `@simplewebauthn/browser`'s `browserSupportsWebAuthn`, without loading the package. */
export const browserHasWebAuthn = (): boolean =>
  typeof globalThis.PublicKeyCredential === "function";

/** True in a browser that has WebAuthn; false on the server and while hydrating (no mismatch). */
export function useWebAuthn(): boolean {
  return useSyncExternalStore(noSubscription, browserHasWebAuthn, () => false);
}

/** True in a WebAuthn browser for an account with a passkey. */
export function usePasskeyStepUp(): boolean {
  const hasPasskey = useContext(HasPasskey);
  const supported = useWebAuthn();
  return hasPasskey && supported;
}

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
