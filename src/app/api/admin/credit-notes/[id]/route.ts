import { downloadCreditNotePdf } from "@/server/services/credit-note-download";

export const dynamic = "force-dynamic";

/**
 * P2-12 (C-133): one credit note's PDF for the platform's admin owner or finance (a 303 to a 60 s presigned GET;
 * 409 while the PDF is prepared, which also asks the worker for it again). GET only.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/admin/credit-notes/[id]">,
): Promise<Response> {
  const { id } = await ctx.params;
  return downloadCreditNotePdf(request, id);
}
