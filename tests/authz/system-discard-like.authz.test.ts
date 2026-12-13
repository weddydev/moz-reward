import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { failedJobs } from "@/server/db/schema";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { discardLikeAction, previewDiscardLikeAction, stepUpForDiscardLikeAction } =
  await import("@/features/admin/system/actions");

/**
 * fix-qa-1212 M7: the System page's "Discard all like this" is the admin owner's alone (P2-15 matrix). Allowed calls
 * reach the definer (NOT_FOUND: an unknown example), a stored step-up grant bound to (example, count, time), or the
 * discard's grant check (MFA_REQUIRED: no grant for this example and count). What allowed calls do:
 * tests/integration/system-discard-like.test.ts.
 */
const OWNER = ["admin_owner"] as const;
const LIKE = { count: 1, shownAt: "2026-12-12T10:00:00.000Z" };

let secrets = new Map<string, string>();
/** P4-10 (L6): the step-up re-counts first, so it needs a real example (one match, the count of LIKE). */
let example = "";

beforeAll(async () => {
  const [row] = await db()
    .insert(failedJobs)
    .values({
      queue: "pdf",
      jobName: "kit",
      jobId: newId(),
      payload: { v: 1 },
      error: `Error: authz matrix ${newId()}`,
      attempts: 5,
      failedAt: new Date(Date.now() - 60_000),
      status: "failed",
    })
    .returning({ id: failedJobs.id });
  example = row?.id ?? "";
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

authzMatrix("previewDiscardLikeAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => previewDiscardLikeAction({ failedJobId: newId() }),
});

authzMatrix("stepUpForDiscardLikeAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => stepUpForDiscardLikeAction({ failedJobId: example, ...LIKE, code }));
  },
});

authzMatrix("discardLikeAction", {
  allow: OWNER,
  allowCodes: ["MFA_REQUIRED"],
  run: () => withSession(() => discardLikeAction({ failedJobId: newId(), ...LIKE })),
});
