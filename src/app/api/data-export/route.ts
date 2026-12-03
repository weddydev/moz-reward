import { downloadDsarByLinkRoute } from "@/server/services/dsar-download";

export const dynamic = "force-dynamic";

/** P2-13: a customer's data export for the emailed link's token, sent as a form body. POST only. */
export const POST = downloadDsarByLinkRoute;
