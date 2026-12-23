import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { readAuditLogPage } from "@/server/services/audit-log";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { stepUpForAuditExportAction } = await import("@/features/admin/audit/actions");
const { POST: exportRoute } = await import("@/app/api/admin/audit/export/route");

/**
 * P2-15 (plan §1, §3): the Audit log viewer, its export step-up and the export route are the admin owner's only;
 * support, moderator, finance, shop teams, customers, anonymous callers and view-as sessions are refused. Allowed
 * calls reach the page, a stored grant, or the export's step-up check (MFA_REQUIRED: no grant). What allowed calls
 * do: tests/integration/audit-log-viewer.test.ts.
 */
const OWNER = ["admin_owner"] as const;
const origin = (): string => new URL(env().APP_URL).origin;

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

/** The viewer's read behind the admin gate the pages use (any admin role), as an action-shaped result. */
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

/** The export route's answer as an action result: a file, a 401, a 403, or a 303 back with its reason. */
async function exportResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  if (res.status === 401) return { ok: false, error: { code: "UNAUTHENTICATED", message: "" } };
  if (res.status === 403) return { ok: false, error: { code: "FORBIDDEN", message: "" } };
  const reason = new URL(res.headers.get("location") ?? "http://x/").searchParams.get("export");
  const code =
    reason === "stepup" ? "MFA_REQUIRED" : reason === "denied" ? "FORBIDDEN" : "INTERNAL";
  return { ok: false, error: { code, message: reason ?? "" } };
}

authzMatrix("service readAuditLogPage (/admin/audit)", {
  allow: OWNER,
  run: () => adminService((scope) => readAuditLogPage(scope, {})),
});

authzMatrix("stepUpForAuditExportAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() =>
      stepUpForAuditExportAction({
        code,
        query: "action=shop.close&from=2026-12-01&to=2026-12-07",
      }),
    );
  },
});

authzMatrix("POST /api/admin/audit/export", {
  // No grant for these filters: the owner is let through to the step-up check and sent back with "stepup".
  allow: OWNER,
  allowCodes: ["MFA_REQUIRED"],
  run: () =>
    withSession(async () =>
      exportResult(
        await exportRoute(
          new Request(`${origin()}/api/admin/audit/export`, {
            method: "POST",
            headers: {
              origin: origin(),
              "sec-fetch-site": "same-origin",
              "content-type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({ action: "shop.close" }).toString(),
          }),
        ),
      ),
    ),
});
