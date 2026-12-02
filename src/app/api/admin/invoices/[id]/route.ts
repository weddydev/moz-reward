import { downloadInvoicePdf } from "@/server/services/invoice-download";

export const dynamic = "force-dynamic";

/**
 * P2-09: one invoice's PDF for the platform's admin owner or finance (a 303 to a 60 s presigned GET; 409 while the
 * PDF is prepared, which also asks the worker for it again). GET only.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/admin/invoices/[id]">,
): Promise<Response> {
  const { id } = await ctx.params;
  return downloadInvoicePdf(request, { kind: "admin" }, id);
}
