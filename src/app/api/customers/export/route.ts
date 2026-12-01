import { downloadExportRoute } from "@/server/services/customer-routes";

export const dynamic = "force-dynamic";

/** P2-03: the owner's customer CSV for a one-time token sent as a form body. POST only. */
export const POST = downloadExportRoute;
