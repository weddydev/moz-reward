"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

/*
 * Passkey step-up in the browser (P5-07 plan row 6; C-118). Every step-up action takes a proof: a code, or a passkey
 * in two calls of the same action (`passkey: "options"` → a challenge bound to this session, purpose and target;
 * then the assertion). The portal layouts say whether the signed-in account has a passkey; the dialogs offer
 * "Use a passkey" only then, and only in a browser that has WebAuthn.
 *
 * This module is only the provider and the hooks (every shop and admin page loads it through the layouts); the
 * prompt itself is `prove-with-passkey.ts`, loaded by the dialogs that offer it (P5-08 initial-JS ceilings).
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
