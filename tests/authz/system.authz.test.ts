import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { failedJobAction, stepUpForJobRetryAction } from "@/features/admin/system/actions";
import { newId } from "@/lib/id";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { failedJobs } from "@/server/db/schema";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { readSystemPage } from "@/server/services/system-page";
import { adminServiceResult, authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// P2-15 step D (plan §1): retrying or discarding a failed job is the admin owner's (with TOTP) alone. An unknown id
// still means the policy let the call through (NOT_FOUND from the definer).
authzMatrix("failedJobAction", {
  allow: ["admin_owner"],
  run: () => failedJobAction({ failedJobId: newId(), action: "discard" }),
  allowCodes: ["NOT_FOUND"],
});

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  // The step-up checks a real code: the owner's authenticator app, and the viewing owner's.
  const owners = ROLES.filter((r) => (VIEWING_AS[r] ?? r) === "admin_owner");
  secrets = await giveAuthenticators(
    owners.map((r) => {
      const id = w.principals[r]?.userId;
      if (!id) throw new Error(`no ${r} in the matrix world`);
      return id;
    }),
  );
});

// The retry's step-up is the owner's alone too. The right code succeeds; a re-run inside the same 30 s step is a
// replay (VALIDATION), still allowed. The matrix principals carry no session id, and a grant is bound to one.
authzMatrix("stepUpForJobRetryAction", {
  allow: ["admin_owner"],
  allowCodes: ["VALIDATION"],
  run: async () => {
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    const p = await currentPrincipal();
    const code = currentTotp(secrets.get(p?.userId ?? ""));
    return runAsPrincipal(p ? { ...p, sessionId: newId() } : null, () =>
      stepUpForJobRetryAction({ failedJobId: newId(), code }),
    );
  },
});

// The System page's read (failed jobs + integrity) is the owner's too (P2-15 security review L-6): the page's admin
// gate lets any admin role in, `readSystemPage` itself refuses all but the owner.
authzMatrix("service readSystemPage (/admin/system)", {
  allow: ["admin_owner"],
  run: () => adminServiceResult((scope) => readSystemPage(scope, undefined)),
});

it("[P2-15] the owner's retry moves the row and takes only an id and an action", async () => {
  const w = await world();
  const [row] = await db()
    .insert(failedJobs)
    .values({
      queue: "email",
      jobName: "magic-link",
      jobId: newId(),
      payload: {},
      error: "Error: smtp refused",
      attempts: 3,
    })
    .returning({ id: failedJobs.id });
  const id = row?.id ?? "";
  const res = await runAsPrincipal(w.principals.admin_owner, () =>
    failedJobAction({ failedJobId: id, action: "retry" }),
  );
  expect(res).toMatchObject({ ok: true, data: { status: "retrying" } });
  expect((await db().select().from(failedJobs).where(eq(failedJobs.id, id)))[0]?.status).toBe(
    "retrying",
  );
  for (const input of [
    { failedJobId: id, action: "replay" },
    { failedJobId: "not-a-uuid", action: "retry" },
    { failedJobId: id, action: "retry", status: "succeeded" },
  ]) {
    const bad = await runAsPrincipal(w.principals.admin_owner, () =>
      failedJobAction(input as never),
    );
    expect(bad, JSON.stringify(input)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  }
});
