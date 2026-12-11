import { streamModerationPhoto } from "@/server/services/moderation-photo";

export const dynamic = "force-dynamic";

/** P4-04 step F: a moderator's view of one listing photo, streamed from private storage. GET only. */
export function GET(request: Request): Promise<Response> {
  return streamModerationPhoto(request);
}
