import { listingUploadStateRoute } from "@/server/services/listing-upload-routes";

export const dynamic = "force-dynamic";

/** P4-01: one listing photo's state while the image job runs (polled by the sell form). */
export const GET = listingUploadStateRoute;
