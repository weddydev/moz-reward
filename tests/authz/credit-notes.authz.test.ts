import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { readCreditNotesPage } from "@/server/services/credit-notes";
import { authzMatrix, type Role, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";
import { setSettings } from "../support/billing";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { issueCreditNoteAction, stepUpForCreditNoteAction } =
  await import("@/features/admin/plans/credit-note-actions");
const { GET: adminCreditNote } = await import("@/app/api/admin/credit-notes/[id]/route");

/**
 * P2-12 step E (C-133; plan §1, §5): credit notes are issued (with a TOTP step-up for that invoice), listed and
 * downloaded by admin owner/finance only. Support, moderators, shop teams (owners included: no shop route),
 * customers and anonymous callers are refused; an admin without an MFA session is refused. A random invoice or credit
 * note id takes an allowed admin to the scoped lookup (NOT_FOUND). What allowed calls do:
 * tests/integration/credit-notes.test.ts.
 */
const ISSUERS = ["admin_owner", "admin_finance"] as const;

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  await setSettings();
  // The issuers' authenticator apps (the step-up checks a real code), the viewing admin's too.
  const issuers = ROLES.filter((r) => (ISSUERS as readonly Role[]).includes(VIEWING_AS[r] ?? r));
  secrets = await giveAuthenticators(
    issuers.map((r) => {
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

/** A service read behind the admin gate the page uses (any admin role), as an action-shaped result. */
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

async function asResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 303) return { ok: true, data: null };
  const body = (await res.json()) as { error: { code: string; message: string } };
  const code = (body.error.code === "NOT_READY" ? "CONFLICT" : body.error.code) as never;
  return { ok: false, error: { code, message: body.error.message } };
}

authzMatrix("stepUpForCreditNoteAction", {
  // The admin's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: ISSUERS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    const userId = (await currentPrincipal())?.userId ?? "";
    const code = currentTotp(secrets.get(userId));
    return withSession(() => stepUpForCreditNoteAction({ invoiceId: newId(), code }));
  },
});

authzMatrix("issueCreditNoteAction", {
  allow: ISSUERS,
  allowCodes: ["NOT_FOUND"],
  run: () =>
    withSession(() =>
      issueCreditNoteAction({
        invoiceId: newId(),
        amountPence: 100,
        reason: "Charged for the wrong month",
      }),
    ),
});

authzMatrix("GET /api/admin/credit-notes/[id]", {
  allow: ISSUERS,
  allowCodes: ["NOT_FOUND"],
  run: async () => {
    const id = newId();
    return asResult(
      await adminCreditNote(new Request(`http://localhost:3100/api/admin/credit-notes/${id}`), {
        params: Promise.resolve({ id }),
      }),
    );
  },
});

authzMatrix("service readCreditNotesPage (credit notes on Plans & payments)", {
  allow: ISSUERS,
  run: () => adminService((scope) => readCreditNotesPage(scope)),
});
