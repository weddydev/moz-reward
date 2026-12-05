import { z } from "zod";

/**
 * Input of the audit export's step-up action (P2-15 plan §3): the code and the filters as the page's query string
 * (the same keys the export form posts), so the server derives the one canonical filter string the grant is bound to.
 */
export const auditExportStepUpInput = z
  .object({
    code: z.string().trim().min(6).max(12),
    query: z.string().max(512),
  })
  .strict();
