import { auditExportRoute } from "@/server/services/audit-export-route";

export const dynamic = "force-dynamic";

/** P2-15: the admin owner's audit log CSV (filters in a same-origin form POST, behind a step-up). POST only. */
export const POST = auditExportRoute;
