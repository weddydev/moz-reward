import { vi } from "vitest";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { authzMatrix } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  cancelReplacementAction,
  completeReplacementAction,
  createTagBatchAction,
  markTagBatchAction,
  regenerateTagBatchAction,
  sendReplacementAction,
  tagBatchStatusAction,
} = await import("@/features/admin/qr-nfc/actions");
const { GET: tagSheet } = await import("@/app/api/admin/tag-batches/[id]/sheet/route");

/**
 * P2-14: admin QR & NFC is the platform's admin owner's and support's (PRODUCT §16; the route table gives the page
 * to the same two). Moderators, finance, an admin without MFA, every shop role and customers are refused. A random
 * id takes an allowed admin to the scoped lookup (NOT_FOUND); an unknown shop code to VALIDATION. What allowed
 * calls do: tests/integration/tag-batches.test.ts.
 */
const TEAM = ["admin_owner", "admin_support"] as const;

authzMatrix("createTagBatchAction", {
  allow: TEAM,
  allowCodes: ["VALIDATION"],
  run: () => createTagBatchAction({ shops: "ZZZZZZ", tagsPerShop: 1 }),
});

authzMatrix("markTagBatchAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => markTagBatchAction({ batchId: newId(), shopId: null, to: "shipped" }),
});

/**
 * P2-16 (F1 verdicts): "Regenerate" and the page's status poll are owner/support only too. A viewing admin is still
 * an admin owner/support on the admin pages (the harness's viewing columns run as their admin column, P2-12); the
 * view-as scope itself never reaches them (requireAdminRole mints an admin scope, and the job refuses any other kind).
 * A random id: NOT_FOUND for Regenerate, an empty answer for the status read.
 */
authzMatrix("regenerateTagBatchAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => regenerateTagBatchAction({ batchId: newId() }),
});

authzMatrix("tagBatchStatusAction", {
  allow: TEAM,
  run: () => tagBatchStatusAction({ ids: [newId()] }),
});

authzMatrix("sendReplacementAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => sendReplacementAction({ taskId: newId(), tagId: newId() }),
});

authzMatrix("completeReplacementAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => completeReplacementAction({ taskId: newId() }),
});

authzMatrix("cancelReplacementAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => cancelReplacementAction({ taskId: newId() }),
});

async function asResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 303) return { ok: true, data: null };
  const body = (await res.json()) as { error: { code: string; message: string } };
  const code = (body.error.code === "NOT_READY" ? "CONFLICT" : body.error.code) as never;
  return { ok: false, error: { code, message: body.error.message } };
}

authzMatrix("GET /api/admin/tag-batches/[id]/sheet", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: async () => {
    const id = newId();
    return asResult(
      await tagSheet(new Request(`http://localhost:3100/api/admin/tag-batches/${id}/sheet`), {
        params: Promise.resolve({ id }),
      }),
    );
  },
});
