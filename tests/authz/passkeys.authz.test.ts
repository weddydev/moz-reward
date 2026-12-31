import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { authzMatrix, ROLES, type Role, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { removePasskeyAction, stepUpForPasskeyAddAction } =
  await import("@/features/auth/passkey-actions");

/**
 * P5-07 (plan row 6, HIGH-3): managing one's own passkeys is for staff and admin accounts with an MFA session, every
 * role alike (an admin owner without a passkey too: adding one is how they pass the owner rule). Customers, password-
 * only sessions, inactive staff and anonymous callers are refused. What allowed calls do:
 * tests/integration/passkey-step-up.test.ts.
 */
const MANAGERS: Role[] = [
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
];

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  // Not the review account: the seal (0168) refuses it any two-factor row, and every entry here refuses it before a code.
  const ids = ROLES.filter((r) => r !== "review_account")
    .map((r) => w.principals[r]?.userId)
    .filter((id): id is string => !!id);
  secrets = await giveAuthenticators([...new Set(ids)]);
});

/** The matrix principals carry no auth session id; a step-up grant is bound to one, so give them one. */
async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: newId() } : null, fn);
}

async function myCode(): Promise<string> {
  await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
  const userId = (await currentPrincipal())?.userId ?? "";
  return currentTotp(secrets.get(userId));
}

authzMatrix("stepUpForPasskeyAddAction", {
  // The right code stores the grant; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: MANAGERS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => stepUpForPasskeyAddAction({ code }));
  },
});

authzMatrix("removePasskeyAction", {
  // A random id is never the caller's passkey: allowed roles get NOT_FOUND after the step-up (or a replay).
  allow: MANAGERS,
  allowCodes: ["NOT_FOUND", "VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => removePasskeyAction({ passkeyId: newId(), code }));
  },
});
