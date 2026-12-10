import { submitListingUploadRoute } from "@/server/services/listing-upload-routes";

export const dynamic = "force-dynamic";

/** P4-01: the browser's PUT of a listing photo finished; pins the object's ETag and queues the image job. */
export const POST = submitListingUploadRoute;
