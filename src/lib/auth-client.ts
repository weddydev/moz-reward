import { magicLinkClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/** Browser auth client (same origin; /api/auth). Passkey ceremonies use `auth-client-passkey`, loaded on demand. */
export const authClient = createAuthClient({
  plugins: [magicLinkClient(), twoFactorClient()],
});
