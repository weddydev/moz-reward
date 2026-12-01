import { downloadKitFile } from "@/server/services/kit-download";

export const dynamic = "force-dynamic";

/** P2-06: the shop's QR & NFC kit PDF (poster | tent), for its owner or staff. GET only. */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/shops/[shopId]/kit/[kind]">,
): Promise<Response> {
  const { shopId, kind } = await ctx.params;
  return downloadKitFile(request, shopId, kind);
}
