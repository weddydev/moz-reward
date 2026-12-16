import { z } from "zod";
import { refineStepUpProof, stepUpProofFields } from "@/lib/step-up-proof";

/**
 * Input of the audit export's step-up action (P2-15 plan §3): the code and the filters as the page's query string
 * (the same keys the export form posts), so the server derives the one canonical filter string the grant is bound to.
 */
export const auditExportStepUpInput = z
  .object({
    ...stepUpProofFields,
    query: z.string().max(512),
  })
  .strict()
  .superRefine(refineStepUpProof);
