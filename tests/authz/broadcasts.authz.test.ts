import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { readBroadcasts } from "@/server/services/broadcasts";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { cancelBroadcastAction, createBroadcastAction, stepUpForBroadcastAction } =
  await import("@/features/admin/broadcasts/actions");

/**
 * [P4-09] Platform broadcasts (plan docs/plans/p4-09.md §2 decision 10, §4; P2-12 matrix: admin owner only). Allowed
 * calls reach a stored step-up grant, the send's step-up check (MFA_REQUIRED: no grant for this content, nothing
 * saved) or the cancel's lookup (NOT_FOUND: no such broadcast). What allowed calls do:
 * tests/integration/broadcasts.test.ts.
 */
const OWNER = ["admin_owner"] as const;

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  const stepping = ROLES.filter((r) => (VIEWING_AS[r] ?? r) === "admin_owner");
  secrets = await giveAuthenticators(
    stepping.map((r) => {
      const id = w.principals[r]?.userId;
      if (!id) throw new Error(`no ${r} in the matrix world`);
      return id;
    }),
  );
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

/** The page's read behind the admin gate (any admin role), as an action-shaped result. */
async function adminService(run: (scope: AdminScope) => Promise<unknown>) {
  try {
    const scope = await requireAdminRole(
      ["owner", "support", "moderator", "finance"],
      await currentPrincipal(),
    );
    return { ok: true as const, data: await run(scope) };
  } catch (err) {
    if (isAppError(err))
      return { ok: false as const, error: { code: err.code, message: err.message } };
    throw err;
  }
}

const draft = {
  title: "Planned maintenance tonight",
  body: "The app may be slow from 10pm to 11pm.",
  when: { kind: "now" as const },
  showDays: 7,
};

authzMatrix("service readBroadcasts (/admin/broadcasts)", {
  allow: OWNER,
  run: () => adminService((scope) => readBroadcasts(scope)),
});

authzMatrix("stepUpForBroadcastAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => stepUpForBroadcastAction({ ...draft, code }));
  },
});

authzMatrix("createBroadcastAction", {
  // No grant for this content: the owner is let through to the step-up check (MFA_REQUIRED), nothing saved.
  allow: OWNER,
  allowCodes: ["MFA_REQUIRED"],
  run: () => withSession(() => createBroadcastAction({ ...draft, title: "Another notice" })),
});

authzMatrix("cancelBroadcastAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => cancelBroadcastAction({ broadcastId: newId() }),
});
