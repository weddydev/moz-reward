"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { requestFailedJobAction } from "@/server/services/system-page";

/**
 * System page (P2-15 step D, plan §1, §4, §7): an admin owner retries or discards one failed job. Admin gate (MFA
 * session, IP allowlist C-24), then the service and the moz_ops_admin definer (retry only from `failed`, never an
 * erased payload; discard only from `failed`). 30 per 10 minutes per owner, closed when Redis is down. The service
 * writes the audit row (`job.retry` / `job.discard`) and the worker's outbox row in one transaction.
 */
export const failedJobAction = defineAction({
  name: "system.failed-job",
  input: z.object({ failedJobId: z.uuid(), action: z.enum(["retry", "discard"]) }).strict(),
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 30, windowSec: 600, failMode: "closed" },
  handler: (input, scope, { ip }) => requestFailedJobAction(scope, { ...input, ip }),
});
