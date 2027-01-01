import { liveResponse } from "@/server/ops/ready";

/** P0-13: liveness. Public, no I/O, only the release header (src/server/ops/ready.ts). */
export const dynamic = "force-dynamic";

export function GET(): Response {
  return liveResponse();
}
