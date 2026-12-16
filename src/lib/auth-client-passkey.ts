import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/react";

/**
 * Browser auth client for the passkey ceremonies only (same origin; /api/auth): passkey sign-in and adding a passkey.
 * Loaded with `import()` when one starts, so the sign-in, re-authentication and account pages don't ship the
 * passkey client (`@better-auth/passkey` + `@simplewebauthn/browser`, ~11 KB gzip) up front (P5-08 initial-JS
 * ceilings; `src/lib/client-bundle.guard.test.ts`). Both callers reload or refresh after it, so it needs no shared
 * session store with `authClient`.
 */
export const passkeyAuthClient = createAuthClient({ plugins: [passkeyClient()] });
