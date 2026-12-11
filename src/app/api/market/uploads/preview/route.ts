import { streamListingPhotoPreview } from "@/server/services/listing-photo-preview";

export const dynamic = "force-dynamic";

/** P4-01 step G2: the owner's own view of one of their listing photos, streamed from private storage. GET only. */
export function GET(request: Request): Promise<Response> {
  return streamListingPhotoPreview(request);
}
