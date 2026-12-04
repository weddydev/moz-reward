import { POST as cancelLink } from "@/app/api/account/recovery/cancel/route";
import { POST as confirmLink } from "@/app/api/account/recovery/confirm/route";
import { cancelMyRecoveryAction } from "@/features/me/actions";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { env } from "@/server/env";
import { authzMatrix, ROLES, type Role } from "./harness";

/**
 * P2-13 step D: the account recovery link routes. The link's token is the credential, so every role (signed in or
 * not) reaches the definer's token check; a token that names nothing comes back "invalid" (NOT_FOUND here). Which
 * request a token confirms or cancels is proven with real rows in tests/integration/account-recovery.test.ts.
 */

const origin = (): string => new URL(env().APP_URL).origin;

const form = (path: string): Request =>
  new Request(`${origin()}${path}`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ recoveryId: newId(), token: "A".repeat(43) }).toString(),
  });

/** The routes answer a browser form with a 303 back to the page and a short result. */
function linkResult(res: Response): ActionResult<unknown> {
  if (res.status === 403) return { ok: false, error: { code: "FORBIDDEN", message: "" } };
  const result = new URL(res.headers.get("location") ?? "http://x/").searchParams.get("result");
  if (result === "confirmed" || result === "cancelled") return { ok: true, data: null };
  const code = result === "invalid" ? "NOT_FOUND" : "INTERNAL";
  return { ok: false, error: { code, message: result ?? "" } };
}

authzMatrix("POST /api/account/recovery/confirm", {
  allow: [...ROLES],
  allowCodes: ["NOT_FOUND"],
  run: async () => linkResult(await confirmLink(form("/api/account/recovery/confirm"))),
});

authzMatrix("POST /api/account/recovery/cancel", {
  allow: [...ROLES],
  allowCodes: ["NOT_FOUND"],
  run: async () => linkResult(await cancelLink(form("/api/account/recovery/cancel"))),
});

// Step G3: Me's Cancel. Any signed-in account acts only on a recovery of its own (the definer matches app.user_id), so
// a request nobody owns comes back "not found"; signed out is refused before anything is read. Cancelling one's own
// request (and not another's) is proven with real rows in tests/integration/me-notices.test.ts.
const SIGNED_IN: Role[] = ROLES.filter((r) => r !== "anonymous");

authzMatrix("cancelMyRecoveryAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => cancelMyRecoveryAction({ recoveryId: newId() }),
});
