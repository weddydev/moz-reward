"use server";

import { z } from "zod";
import {
  type PasskeyStepUpOptions,
  refineStepUpProof,
  stepUpProofFields,
  stepUpProofOf,
} from "@/lib/step-up-proof";
import { ISO_INSTANT_MAX } from "@/lib/time";
import { defineAction } from "@/server/actionTemplate";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { AppError } from "@/server/errors";
import {
  checkDiscardLikeCount,
  discardLikeJobs,
  discardLikeTarget,
  previewDiscardLikeJobs,
  requestFailedJobAction,
} from "@/server/services/system-page";

const STEP_UP_NO_AUTHENTICATOR =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";

/**
 * System page (P2-15 step D, plan §1, §4, §7): an admin owner retries or discards one failed job. Admin gate (MFA
 * session, IP allowlist C-24), then the service and the moz_ops_admin definer (retry only from `failed`, never an
 * erased payload; discard only from `failed`). 30 per 10 minutes per owner, closed when Redis is down. The service
 * writes the audit row (`job.retry` / `job.discard`) and the worker's outbox row in one transaction. Retrying a mail
 * job that makes a new account link answers MFA_REQUIRED until `stepUpForJobRetryAction` confirmed it (P5-14).
 */
export const failedJobAction = defineAction({
  name: "system.failed-job",
  input: z.object({ failedJobId: z.uuid(), action: z.enum(["retry", "discard"]) }).strict(),
  authorize: async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(["owner"], p),
    sessionId: p?.sessionId,
  }),
  rateLimit: { max: 30, windowSec: 600, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    requestFailedJobAction(scope, { ...input, ip, sessionId }),
});

/** The step-up for one failed job's retry, bound to that job (P5-14). */
export const stepUpForJobRetryAction = defineAction({
  name: "system.failed-job.step-up",
  input: z
    .object({ failedJobId: z.uuid(), ...stepUpProofFields })
    .strict()
    .superRefine(refineStepUpProof),
  authorize: async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(["owner"], p),
    sessionId: p?.sessionId,
  }),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (
    input,
    { scope, sessionId },
    { ip },
  ): Promise<{ confirmed: true } | PasskeyStepUpOptions> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return stepUp({
      target: {
        sessionId,
        userId: scope.userId,
        retryJobId: input.failedJobId,
        purpose: "jobs-retry",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: STEP_UP_NO_AUTHENTICATOR,
    });
  },
});

const discardLikeInput = z.object({ failedJobId: z.uuid() }).strict();
const discardLikeConfirm = z
  .object({
    failedJobId: z.uuid(),
    count: z.number().int().min(1).max(500),
    shownAt: z.iso.datetime().max(ISO_INSTANT_MAX),
  })
  .strict();

/**
 * fix-qa-1212 M7 "Discard all like this" (admin owner): the preview (how many file-job dead letters share the
 * example's queue, job and error, and when that was counted), the step-up bound to (example, count, time) (S7), and
 * the discard, which uses that grant up. Own limit, fail closed: 10 discards an hour per owner.
 */
export const previewDiscardLikeAction = defineAction({
  name: "system.discard-like.preview",
  input: discardLikeInput,
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 60, windowSec: 600, failMode: "closed" },
  handler: ({ failedJobId }, scope) => previewDiscardLikeJobs(scope, failedJobId),
});

export const stepUpForDiscardLikeAction = defineAction({
  name: "system.discard-like.step-up",
  input: discardLikeConfirm.extend(stepUpProofFields).superRefine(refineStepUpProof),
  authorize: async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(["owner"], p),
    sessionId: p?.sessionId,
  }),
  // Security review L2: SECURITY §6 burst per action (step-up), as broadcasts.step-up.
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: async (
    input,
    { scope, sessionId },
    { ip },
  ): Promise<{ confirmed: true } | PasskeyStepUpOptions> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    // Security review L6: never a grant for more jobs than match now (checked before the code is spent).
    await checkDiscardLikeCount(scope, input.failedJobId, input.count);
    return stepUp({
      target: {
        sessionId,
        userId: scope.userId,
        discardTarget: discardLikeTarget(input.failedJobId, input.count, input.shownAt),
        purpose: "jobs-discard",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: STEP_UP_NO_AUTHENTICATOR,
    });
  },
});

export const discardLikeAction = defineAction({
  name: "system.discard-like",
  input: discardLikeConfirm,
  authorize: async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(["owner"], p),
    sessionId: p?.sessionId,
  }),
  rateLimit: { max: 10, windowSec: 3_600, failMode: "closed" },
  handler: ({ failedJobId, count, shownAt }, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return discardLikeJobs(scope, { exampleId: failedJobId, count, shownAt, sessionId, ip });
  },
});
