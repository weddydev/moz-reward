import "server-only";
import { defineRoute } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import {
  ISSUE_INPUT,
  type IssuedUpload,
  issueUpload,
  readUploadState,
  submitUpload,
  UPLOAD_LIMITS,
  UPLOAD_REF,
  type UploadState,
} from "./uploads";

/** Presigned URLs and upload states are personal and short-lived: never cached. */
const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * `POST /api/uploads` (P2-05, ARCHITECTURE §8): a presigned PUT for one image into the private `incoming/` prefix,
 * signed for the exact type and size. JSON `{ shopId, purpose, contentType, size }`. Owners (any purpose) and
 * staff (receipt photos) of the shop; the service refuses the rest with a reason.
 */
export const issueUploadRoute = defineRoute({
  name: "uploads.issue",
  input: ISSUE_INPUT,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  rateLimit: { ...UPLOAD_LIMITS.issue, failMode: "closed" },
  transaction: true,
  maxBodyBytes: 512,
  headers: NO_STORE,
  status: 201,
  handler: async (input, scope, { tx }): Promise<IssuedUpload> => {
    if (!tx) throw new Error("uploads.issue runs in a transaction");
    return issueUpload(scope, input, tx);
  },
});

/** `POST /api/uploads/submit`: the browser's PUT finished; queue the image job. JSON `{ shopId, uploadId }`. */
export const submitUploadRoute = defineRoute({
  name: "uploads.submit",
  input: UPLOAD_REF,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  rateLimit: { ...UPLOAD_LIMITS.submit, failMode: "closed" },
  maxBodyBytes: 256,
  headers: NO_STORE,
  handler: (input, scope): Promise<UploadState> => submitUpload(scope, input.uploadId),
});

/** `GET /api/uploads/state?shopId=…&uploadId=…`: where the image job is (the page polls until it settles). */
export const uploadStateRoute = defineRoute({
  name: "uploads.state",
  input: UPLOAD_REF,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  rateLimit: { ...UPLOAD_LIMITS.state, failMode: "open" },
  headers: NO_STORE,
  handler: (input, scope): Promise<UploadState> => readUploadState(scope, input.uploadId),
});
