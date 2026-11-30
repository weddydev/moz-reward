import { downloadReceiptPhoto } from "@/server/services/receipt-photo";

export const dynamic = "force-dynamic";

/** C-96 (P2-05): a receipt's photo for the shop's team (owner or staff), streamed from private storage. GET only. */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/shops/[shopId]/receipts/[receiptId]/photo">,
): Promise<Response> {
  const { shopId, receiptId } = await ctx.params;
  return downloadReceiptPhoto(request, shopId, receiptId);
}
