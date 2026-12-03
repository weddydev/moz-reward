import { downloadOwnDsarRoute } from "@/server/services/dsar-download";

export const dynamic = "force-dynamic";

/** P2-13: the signed-in customer's own data export (form `requestId`). POST only. */
export const POST = downloadOwnDsarRoute;
