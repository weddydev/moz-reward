import { downloadAnalyticsCsv } from "@/server/services/analytics";

export const dynamic = "force-dynamic";

/** P2-07: the shop's analytics as CSV (aggregates only, `?range=7|30|90`), for its owner or staff. GET only. */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/shops/[shopId]/analytics">,
): Promise<Response> {
  const { shopId } = await ctx.params;
  return downloadAnalyticsCsv(request, shopId);
}
