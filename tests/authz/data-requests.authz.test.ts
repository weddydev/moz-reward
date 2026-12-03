import { POST as linkDownload } from "@/app/api/data-export/route";
import { POST as ownDownload } from "@/app/api/me/data-export/route";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { env } from "@/server/env";
import { authzMatrix, ROLES, type Role } from "./harness";

/**
 * P2-13 step C: the DSAR download routes. Each runs for every role with an export nobody owns, so a role the
 * route lets through reaches the definer and is sent back with "expired" (NOT_FOUND); a refused one is stopped
 * before it. Whose export a caller gets (only their own, or the one the token names; never an admin's pick) is
 * proven with real rows in tests/integration/dsar-export.test.ts.
 */

const SIGNED_IN: Role[] = ROLES.filter((r) => r !== "anonymous");

const origin = (): string => new URL(env().APP_URL).origin;

const form = (path: string, body: Record<string, string>): Request =>
  new Request(`${origin()}${path}`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });

/** The routes answer a browser form: a file, or a 303 back to the page with a reason. */
async function downloadResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  if (res.status === 401) return { ok: false, error: { code: "UNAUTHENTICATED", message: "" } };
  const reason = new URL(res.headers.get("location") ?? "http://x/").searchParams.get("data");
  const code = reason === "expired" ? "NOT_FOUND" : reason === "denied" ? "FORBIDDEN" : "INTERNAL";
  return { ok: false, error: { code, message: reason ?? "" } };
}

authzMatrix("POST /api/me/data-export", {
  // Any signed-in account downloads only its own export (the definer matches app.user_id).
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: async () =>
    downloadResult(await ownDownload(form("/api/me/data-export", { requestId: newId() }))),
});

authzMatrix("POST /api/data-export", {
  // The emailed link needs no session (a blocked customer keeps the right of access): everyone reaches the token
  // check, and a token that names nothing is "expired".
  allow: [...ROLES],
  allowCodes: ["NOT_FOUND"],
  run: async () =>
    downloadResult(
      await linkDownload(form("/api/data-export", { requestId: newId(), token: "A".repeat(43) })),
    ),
});
