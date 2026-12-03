import { downloadInvoicePdf } from "@/server/services/invoice-download";

export const dynamic = "force-dynamic";

/**
 * P2-09: one of the shop's invoices as a PDF, for its owner only (the invoice mail links here, sign-in first).
 * A 303 to a 60 s presigned GET; 409 while the PDF is prepared. GET only.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/shops/[shopId]/invoices/[id]">,
): Promise<Response> {
  const { shopId, id } = await ctx.params;
  return downloadInvoicePdf(request, { kind: "shop", shopId }, id);
}
