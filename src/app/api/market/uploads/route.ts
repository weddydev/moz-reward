import { issueListingUploadRoute } from "@/server/services/listing-upload-routes";

export const dynamic = "force-dynamic";

/** P4-01: a presigned PUT for one listing photo into the private `incoming/listings/` prefix (a customer's own). */
export const POST = issueListingUploadRoute;
