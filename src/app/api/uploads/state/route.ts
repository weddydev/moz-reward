import { uploadStateRoute } from "@/server/services/upload-routes";

export const dynamic = "force-dynamic";

/** P2-05: one upload's state while the image job runs (polled by the page). */
export const GET = uploadStateRoute;
