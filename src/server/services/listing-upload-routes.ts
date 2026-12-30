import "server-only";
import { defineRoute } from "@/server/actionTemplate";
import { requireMarketplaceCustomer } from "./marketplace-gate";
import {
  type IssuedUpload,
  issueListingUpload,
  LISTING_ISSUE_INPUT,
  LISTING_UPLOAD_LIMITS,
  LISTING_UPLOAD_REF,
  readUploadState,
  submitUpload,
  type UploadState,
} from "./uploads";

/** Presigned URLs and upload states are personal and short-lived: never cached. */
const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * `POST /api/market/uploads` (P4-01 plan §3): a presigned PUT for one listing photo into the private
 * `incoming/listings/` prefix, signed for the exact type and size. JSON `{ contentType, size }`. A customer account
 * while the marketplace is on; 20 per 10 minutes (fail closed), at most 20 on their way.
 */
export const issueListingUploadRoute = defineRoute({
  name: "market.uploads.issue",
  input: LISTING_ISSUE_INPUT,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.uploads.issue"),
  rateLimit: { ...LISTING_UPLOAD_LIMITS.issue, failMode: "closed" },
  // Not transactional: the service opens its own two, with the quota's Redis call between them (P4-A close C8).
  maxBodyBytes: 256,
  headers: NO_STORE,
  status: 201,
  handler: (input, scope): Promise<IssuedUpload> => issueListingUpload(scope, input),
});

/** `POST /api/market/uploads/submit`: the browser's PUT finished; queue the image job. JSON `{ uploadId }`. */
export const submitListingUploadRoute = defineRoute({
  name: "market.uploads.submit",
  input: LISTING_UPLOAD_REF,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.uploads.submit"),
  rateLimit: { ...LISTING_UPLOAD_LIMITS.submit, failMode: "closed" },
  maxBodyBytes: 256,
  headers: NO_STORE,
  handler: (input, scope): Promise<UploadState> => submitUpload(scope, input.uploadId),
});

/** `GET /api/market/uploads/state?uploadId=…`: where the image job is (the sell form polls until it settles). */
export const listingUploadStateRoute = defineRoute({
  name: "market.uploads.state",
  input: LISTING_UPLOAD_REF,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.uploads.state"),
  rateLimit: { ...LISTING_UPLOAD_LIMITS.state, failMode: "open" },
  headers: NO_STORE,
  handler: (input, scope): Promise<UploadState> => readUploadState(scope, input.uploadId),
});
