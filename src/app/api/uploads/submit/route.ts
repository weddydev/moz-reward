import { submitUploadRoute } from "@/server/services/upload-routes";

export const dynamic = "force-dynamic";

/** P2-05: the browser's PUT finished; pins the object's ETag and queues the image job. */
export const POST = submitUploadRoute;
