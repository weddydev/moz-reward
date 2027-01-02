import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import type { ActionResult } from "@/server/actionTemplate";
import { hotp } from "@/server/auth/totp";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { twoFactors } from "@/server/db/schema";
import { env } from "@/server/env";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { listApplicationsPage, readApplicationDetail } from "@/server/services/applications";
import { readPlansPage } from "@/server/services/billing";
import { adminServiceResult, authzMatrix, type Role, ROLES, VIEWING_AS, world } from "./harness";
import { activation, SETTINGS, setSettings, today } from "../support/billing";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  activateApplicationAction,
  addApplicationNoteAction,
  rejectApplicationAction,
  resendOwnerInviteAction,
  stepUpForActivationAction,
  stepUpForOwnerInviteAction,
} = await import("@/features/admin/applications/actions");
const { recordRenewalAction, saveInvoiceSettingsAction, savePlanPricesAction } =
  await import("@/features/admin/plans/actions");
const { GET: adminInvoice } = await import("@/app/api/admin/invoices/[id]/route");
const { GET: shopInvoice } = await import("@/app/api/shops/[shopId]/invoices/[id]/route");

/**
 * P2-09 (design docs/phases/P2-09-design.md "Roles", as amended by DECISIONS 2 Dec "P2-09 design"): applications are
 * read and noted by admin owner/support/finance (never moderators: they hold PII); rejected, and an activated shop's
 * owner invite re-sent (M5, with a step-up), by owner/support; activated (with a TOTP step-up) and renewed by owner/finance, who also
 * read Plans & payments and download any invoice; the supplier's invoice details are the admin owner's alone (H2). A shop's owner downloads only their own
 * shop's invoices. Shop teams, customers and anonymous callers never reach any of it; an admin without an MFA
 * session is refused. A random application, shop or invoice id takes an allowed admin to the scoped lookup
 * (NOT_FOUND). What allowed calls do: tests/integration/applications-activation.test.ts, billing-jobs.test.ts.
 */

const SESSION_ID = "authz-matrix-session";
const ACTIVATORS = ["admin_owner", "admin_finance"] as const;
const INVITE_RESENDERS = ["admin_owner", "admin_support"] as const;
/** Who confirms with a code somewhere in this file: each has an authenticator in `beforeAll`. */
const STEPS_UP: readonly Role[] = [...ACTIVATORS, ...INVITE_RESENDERS];
const READERS = ["admin_owner", "admin_support", "admin_finance"] as const;

async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: SESSION_ID } : null, fn);
}

const secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  // The activators' and invite re-senders' authenticator apps (the step-up checks a real code), the viewing admin's too (P2-12).
  const viewing = ROLES.filter((r) => STEPS_UP.includes(VIEWING_AS[r] ?? r));
  for (const role of viewing) {
    const userId = w.principals[role]?.userId;
    if (!userId) throw new Error(`no ${role} in the matrix world`);
    const plain = `authz-activate-step-up-${newId()}`;
    secrets.set(userId, plain);
    const secret = await symmetricEncrypt({ key: env().AUTH_SECRET, data: plain });
    const [existing] = await db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
    if (existing) {
      await db()
        .update(twoFactors)
        .set({ secret, verified: true })
        .where(eq(twoFactors.userId, userId));
    } else {
      await db().insert(twoFactors).values({ userId, secret, backupCodes: "[]", verified: true });
    }
  }
  // Issuing needs the supplier's invoice details, so allowed activations and renewals reach the scoped lookup.
  await setSettings();
});

async function asResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 303) return { ok: true, data: null };
  const body = (await res.json()) as { error: { code: string; message: string } };
  // 409 "being prepared" is a business outcome (the caller was let through).
  const code = (body.error.code === "NOT_READY" ? "CONFLICT" : body.error.code) as never;
  return { ok: false, error: { code, message: body.error.message } };
}

/** The caller's right code now, with the shared per-IP second-factor count cleared. */
async function codeNow(): Promise<string> {
  await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
  const userId = (await currentPrincipal())?.userId ?? "";
  return hotp(Buffer.from(secrets.get(userId) ?? "none", "utf8"), Math.floor(Date.now() / 30_000));
}

authzMatrix("stepUpForActivationAction", {
  // The admin's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: ACTIVATORS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await codeNow();
    return withSession(() => stepUpForActivationAction({ applicationId: newId(), code }));
  },
});

authzMatrix("activateApplicationAction", {
  allow: ACTIVATORS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => activateApplicationAction(activation(newId()))),
});

authzMatrix("rejectApplicationAction", {
  allow: ["admin_owner", "admin_support"],
  allowCodes: ["NOT_FOUND"],
  run: () =>
    rejectApplicationAction({ applicationId: newId(), reason: "We couldn't verify the address." }),
});

authzMatrix("stepUpForOwnerInviteAction", {
  // As above: the same code again inside its 30 s step is a replay (VALIDATION), still allowed.
  allow: INVITE_RESENDERS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await codeNow();
    return withSession(() => stepUpForOwnerInviteAction({ applicationId: newId(), code }));
  },
});

authzMatrix("resendOwnerInviteAction", {
  allow: ["admin_owner", "admin_support"],
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => resendOwnerInviteAction({ applicationId: newId() })),
});

authzMatrix("addApplicationNoteAction", {
  allow: READERS,
  allowCodes: ["NOT_FOUND"],
  run: () => addApplicationNoteAction({ applicationId: newId(), body: "Called the owner." }),
});

authzMatrix("recordRenewalAction", {
  allow: ACTIVATORS,
  allowCodes: ["NOT_FOUND"],
  run: () =>
    recordRenewalAction({
      shopId: newId(),
      requestId: newId(),
      months: 1,
      payment: { amountPence: 1900, method: "card", reference: null, paidOn: today() },
    }),
});

authzMatrix("saveInvoiceSettingsAction", {
  allow: ["admin_owner"],
  run: () => saveInvoiceSettingsAction(SETTINGS),
});

authzMatrix("savePlanPricesAction", {
  allow: ["admin_owner"],
  run: () => savePlanPricesAction({ ...NO_PLAN_PRICES, expected: NO_PLAN_PRICES }),
});

authzMatrix("GET /api/admin/invoices/[id]", {
  allow: ACTIVATORS,
  allowCodes: ["NOT_FOUND"],
  run: async () => {
    const id = newId();
    return asResult(
      await adminInvoice(new Request(`http://localhost:3100/api/admin/invoices/${id}`), {
        params: Promise.resolve({ id }),
      }),
    );
  },
});

authzMatrix("GET /api/shops/[shopId]/invoices/[id]", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: async (w) => {
    const id = newId();
    return asResult(
      await shopInvoice(
        new Request(`http://localhost:3100/api/shops/${w.shopA.id}/invoices/${id}`),
        { params: Promise.resolve({ shopId: w.shopA.id, id }) },
      ),
    );
  },
});

authzMatrix("service readApplicationDetail (application detail page)", {
  allow: READERS,
  allowCodes: ["NOT_FOUND"],
  run: () => adminServiceResult((scope) => readApplicationDetail(scope, newId())),
});

authzMatrix("service listApplicationsPage (applications list page)", {
  allow: READERS,
  run: () =>
    adminServiceResult((scope) => listApplicationsPage(scope, { status: "pending", after: null })),
});

authzMatrix("service readPlansPage (Plans & payments page)", {
  allow: ACTIVATORS,
  run: () => adminServiceResult((scope) => readPlansPage(scope, { type: null, page: 0 })),
});
