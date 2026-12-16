import "server-only";
import { DEMO_OTHER_ACCOUNT_IDS } from "@/server/demo-ids";

/**
 * TEMPORARY T-21 (human talha.syed, 16 Dec 2026; DECISIONS "P5-07 landing decisions"): the seeded demo admin owner
 * may use the admin pages without a passkey, because a demo reset re-creates the account and drops its passkeys.
 *
 * Narrow by construction: only the demo seed's fixed admin-owner id (`users.id` is server-assigned, never chosen by
 * a client, and the seed writes this id only in the environments below), and only where the demo seed runs (an
 * allowlist, the same as `assertDemoSeedRuns`). Production and any unknown or missing environment → false (the
 * passkey rule holds). MFA, the admin session limit and the IP allowlist still apply.
 */
const DEMO_ENVS: ReadonlySet<string> = new Set(["local", "test", "staging"]);
const EXEMPT_IDS: ReadonlySet<string> = new Set([DEMO_OTHER_ACCOUNT_IDS.adminOwner]);

export function demoPasskeyExempt(appEnv: string | undefined, userId: string): boolean {
  return appEnv !== undefined && DEMO_ENVS.has(appEnv) && EXEMPT_IDS.has(userId);
}
