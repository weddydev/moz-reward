import { downloadTagSheet } from "@/server/services/tag-batches";

export const dynamic = "force-dynamic";

/**
 * P2-14: an NFC tag batch's printable sheet for the platform's admin owner or support (a 303 to a 60 s presigned
 * GET; 409 while the batch is being generated). GET only.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/admin/tag-batches/[id]/sheet">,
): Promise<Response> {
  const { id } = await ctx.params;
  return downloadTagSheet(request, id);
}
