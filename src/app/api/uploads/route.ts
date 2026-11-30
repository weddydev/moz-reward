import { issueUploadRoute } from "@/server/services/upload-routes";

export const dynamic = "force-dynamic";

/** P2-05: a presigned PUT for one image into the private `incoming/` prefix (owner; staff: receipt photos). */
export const POST = issueUploadRoute;
