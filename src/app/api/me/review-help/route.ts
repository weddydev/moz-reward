import { draftReviewRoute } from "@/server/services/review-help-route";

export const dynamic = "force-dynamic";

/** P3-02: "Help me write it" in the review sheet (POST only; see the service). */
export async function POST(request: Request): Promise<Response> {
  return draftReviewRoute(request);
}
