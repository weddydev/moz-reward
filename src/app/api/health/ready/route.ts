import { readyResponse } from "@/server/ops/ready";

/**
 * P0-13: readiness for deploys and UptimeRobot (Postgres + redis-queue) and, as `?for=caddy`, for Caddy (once ready,
 * Postgres alone; server/ops/ready.ts); detail only with the health token.
 */
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return readyResponse(request);
}
