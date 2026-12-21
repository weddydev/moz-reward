import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { beforeAll, vi } from "vitest";
import { POST as downloadExport } from "@/app/api/customers/export/route";
import { POST as revealPhone } from "@/app/api/customers/phone/route";
import {
  customerDirectoryAction,
  customerExportStateAction,
  customerExportTokenAction,
  requestCustomerExportAction,
  saveMemberNoteAction,
  stepUpForExportAction,
} from "@/features/customers/actions";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { hotp } from "@/server/auth/totp";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { twoFactors } from "@/server/db/schema";
import { env } from "@/server/env";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { authzMatrix, world } from "./harness";

// Outside a request: no headers (demo mode is then the env switch alone) and an empty cookie store.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P2-03: the Customers page's actions and routes. Owners and staff of shop A read the directory and write notes;
 * only shop A's owners step up, export and download (COMPLIANCE §2); a phone reveal is the owner's (staff need
 * the owner's permission, off by default, so the matrix's staff are refused). Every admin role and the other
 * shop's team are refused: an admin reaches a shop's customers only through view-as-shop (P2-12). Which rows a
 * caller gets is proven in tests/integration/customer-actions.test.ts and customers.test.ts.
 */

/** The matrix principals carry no session id; step-up grants are bound to one, so the runs add it. */
const SESSION_ID = "authz-matrix-session";

async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: SESSION_ID } : null, fn);
}

let ownerSecret = "";

beforeAll(async () => {
  // Shop A's owner gets a verified authenticator, stored the way the auth library stores it.
  const w = await world();
  const ownerId = w.principals.owner_own_shop?.userId;
  if (!ownerId) throw new Error("no shop A owner in the matrix world");
  const [existing] = await db().select().from(twoFactors).where(eq(twoFactors.userId, ownerId));
  ownerSecret = `authz-step-up-${newId()}`;
  const secret = await symmetricEncrypt({ key: env().AUTH_SECRET, data: ownerSecret });
  if (existing) {
    await db()
      .update(twoFactors)
      .set({ secret, verified: true })
      .where(eq(twoFactors.userId, ownerId));
  } else {
    await db()
      .insert(twoFactors)
      .values({ userId: ownerId, secret, backupCodes: "[]", verified: true });
  }
});

const origin = (): string => new URL(env().APP_URL).origin;

async function jsonResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

/** The download route answers a browser form: a file, or a 303 back to the page with a reason. */
async function downloadResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  if (res.status === 401) return { ok: false, error: { code: "UNAUTHENTICATED", message: "" } };
  const reason = new URL(res.headers.get("location") ?? "http://x/").searchParams.get("export");
  const code = reason === "expired" ? "NOT_FOUND" : reason === "denied" ? "FORBIDDEN" : "INTERNAL";
  return { ok: false, error: { code, message: reason ?? "" } };
}

authzMatrix("customerDirectoryAction", {
  allow: ["staff_own_shop", "owner_own_shop"],
  run: (w) =>
    customerDirectoryAction({
      shopId: w.shopA.id,
      segment: "all",
      sort: "recent",
      q: "",
      after: null,
      limit: 25,
    }),
});

authzMatrix("saveMemberNoteAction", {
  // A random membership: an allowed role reaches the scoped lookup and gets NOT_FOUND.
  allow: ["staff_own_shop", "owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => saveMemberNoteAction({ shopId: w.shopA.id, membershipId: newId(), body: "Note" }),
});

authzMatrix("POST /api/customers/phone", {
  // Owners only by default: staff need the owner's permission (`can_reveal_phone`), which the matrix staff lack.
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: async (w) =>
    jsonResult(
      await revealPhone(
        new Request(`${origin()}/api/customers/phone`, {
          method: "POST",
          headers: { origin: origin(), "content-type": "application/json" },
          body: JSON.stringify({ shopId: w.shopA.id, membershipId: newId() }),
        }),
      ),
    ),
});

authzMatrix("stepUpForExportAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: ["owner_own_shop"],
  allowCodes: ["VALIDATION"],
  run: async (w) => {
    // Outside a request an action's client IP is "unknown": one small shared second-factor bucket (a quarter of
    // the per-IP limit) that any earlier step-up in this Redis may have used up. Start this case from empty.
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    return withSession(() =>
      stepUpForExportAction({
        shopId: w.shopA.id,
        code: hotp(Buffer.from(ownerSecret, "utf8"), Math.floor(Date.now() / 30_000)),
      }),
    );
  },
});

authzMatrix("requestCustomerExportAction", {
  // With a grant in place the owner's request is queued (or "already being prepared" on a re-run).
  allow: ["owner_own_shop"],
  run: (w) =>
    withSession(async () => {
      const p = await currentPrincipal();
      if (p) {
        await storeStepUpGrant({
          sessionId: SESSION_ID,
          userId: p.userId,
          shopId: w.shopA.id,
          purpose: "customer-export",
        });
      }
      return requestCustomerExportAction({ shopId: w.shopA.id });
    }),
});

authzMatrix("customerExportStateAction", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => customerExportStateAction({ shopId: w.shopA.id, exportId: newId() }),
});

authzMatrix("customerExportTokenAction", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => customerExportTokenAction({ shopId: w.shopA.id, exportId: newId() }),
});

authzMatrix("POST /api/customers/export", {
  // An unknown token: the owner is let through to the token check and sent back with "expired".
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: async (w) =>
    downloadResult(
      await downloadExport(
        new Request(`${origin()}/api/customers/export`, {
          method: "POST",
          headers: { origin: origin(), "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ shopId: w.shopA.id, token: "A".repeat(43) }).toString(),
        }),
      ),
    ),
});
