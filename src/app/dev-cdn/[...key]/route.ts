import { serveDevCdn } from "@/server/images/dev-cdn";

export const dynamic = "force-dynamic";

/** P2-05: the local/test twin of the `cdn.` origin (404 on staging and production). */
export async function GET(
  _request: Request,
  ctx: RouteContext<"/dev-cdn/[...key]">,
): Promise<Response> {
  const { key } = await ctx.params;
  return serveDevCdn(key);
}

export async function HEAD(
  _request: Request,
  ctx: RouteContext<"/dev-cdn/[...key]">,
): Promise<Response> {
  const { key } = await ctx.params;
  return serveDevCdn(key, true);
}
