import { POST as issueUpload } from "@/app/api/uploads/route";
import { GET as uploadState } from "@/app/api/uploads/state/route";
import { POST as submitUpload } from "@/app/api/uploads/submit/route";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { env } from "@/server/env";
import { authzMatrix } from "./harness";

/**
 * P2-05: the upload routes. The shop's owner and staff (receipt photos; the service refuses staff the shop's
 * photos, tests/integration/uploads.test.ts) of shop A only; customers, the other shop's team and every admin
 * role are refused (an admin reaches a shop's settings only through view-as-shop, P2-12).
 */

const origin = (): string => new URL(env().APP_URL).origin;

async function jsonResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200 || res.status === 201) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

const post = (path: string, body: unknown): Request =>
  new Request(`${origin()}${path}`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

authzMatrix("POST /api/uploads", {
  allow: ["staff_own_shop", "owner_own_shop"],
  run: async (w) =>
    jsonResult(
      await issueUpload(
        post("/api/uploads", {
          shopId: w.shopA.id,
          purpose: "receipt",
          contentType: "image/jpeg",
          size: 1024,
        }),
      ),
    ),
});

authzMatrix("POST /api/uploads/submit", {
  // A random upload: an allowed role reaches the scoped lookup and gets NOT_FOUND.
  allow: ["staff_own_shop", "owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: async (w) =>
    jsonResult(
      await submitUpload(post("/api/uploads/submit", { shopId: w.shopA.id, uploadId: newId() })),
    ),
});

authzMatrix("GET /api/uploads/state", {
  allow: ["staff_own_shop", "owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: async (w) =>
    jsonResult(
      await uploadState(
        new Request(`${origin()}/api/uploads/state?shopId=${w.shopA.id}&uploadId=${newId()}`, {
          headers: { origin: origin() },
        }),
      ),
    ),
});
