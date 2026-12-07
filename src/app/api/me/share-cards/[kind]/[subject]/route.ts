import { shareCardResponse } from "@/server/services/share-card-route";

export const dynamic = "force-dynamic";

/** P3-12: a share card (PNG) of the signed-in customer's own reward, ingot or monthly recap (PRODUCT §11). GET only. */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/me/share-cards/[kind]/[subject]">,
): Promise<Response> {
  const { kind, subject } = await ctx.params;
  return shareCardResponse(request, kind, subject);
}
