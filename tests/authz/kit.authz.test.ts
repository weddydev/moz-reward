import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { authzMatrix } from "./harness";
import { ensureBucket } from "../support/storage";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { prepareKitAction, requestTagReplacementAction, retryKitAction } =
  await import("@/features/kit/actions");
const { GET: kitPdf } = await import("@/app/api/shops/[shopId]/kit/[kind]/route");

/**
 * P2-06: the QR & NFC kit is shop A's active team's (owner and staff, with MFA); asking for a replacement NFC tag
 * is its owner's. The other shop's team, customers and every admin role are refused (an admin works on tags from
 * P2-14's admin QR & NFC page). A random tag id takes an allowed owner to the scoped lookup (NOT_FOUND); the
 * download answers an allowed caller with a 303 (to the file, or back to the kit page while it is prepared).
 * What allowed calls do: tests/integration/shop-kit.test.ts.
 */
const TEAM = ["staff_own_shop", "owner_own_shop"] as const;

beforeAll(async () => {
  await ensureBucket();
});

authzMatrix("prepareKitAction", {
  allow: TEAM,
  run: (w) => prepareKitAction({ shopId: w.shopA.id }),
});

// fix-qa-1212 M6: a failed kit file's Try again is the whole team's, like the files themselves.
authzMatrix("retryKitAction", {
  allow: TEAM,
  run: (w) => retryKitAction({ shopId: w.shopA.id, kind: "poster" }),
});

authzMatrix("requestTagReplacementAction", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => requestTagReplacementAction({ shopId: w.shopA.id, tagId: newId() }),
});

async function asResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 303) return { ok: true, data: null };
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

authzMatrix("GET /api/shops/[shopId]/kit/[kind]", {
  allow: TEAM,
  run: async (w) =>
    asResult(
      await kitPdf(new Request(`http://localhost:3100/api/shops/${w.shopA.id}/kit/poster`), {
        params: Promise.resolve({ shopId: w.shopA.id, kind: "poster" }),
      }),
    ),
});
