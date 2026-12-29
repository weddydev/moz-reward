"use server";

import { headers } from "next/headers";
import { defineAction } from "@/server/actionTemplate";
import { completePasswordReset, requestPasswordReset } from "@/server/auth/password-reset";
import { publicScope } from "@/server/authz/scope";
import { completePasswordResetInput, requestPasswordResetInput } from "./password-reset-input";

/**
 * The forgotten password pages' actions (P5-14, docs/plans/fu-A-pwreset.md). Anonymous by design (`public`): asking says
 * the same for every address, and using a link needs its token, which arrives in the action's body only. The limits (per
 * network, per address, all closed when Redis is down) and the security check are the service's, so none is set here.
 */
const VISITOR = publicScope("P5-14: the forgotten password pages");
const visitor = (): Promise<typeof VISITOR> => Promise.resolve(VISITOR);

export const requestPasswordResetAction = defineAction({
  name: "password-reset.request",
  public: true,
  openWhilePrivate: true,
  input: requestPasswordResetInput,
  authorize: visitor,
  handler: ({ email, turnstileToken }, _scope, { ip }) =>
    requestPasswordReset({ email, ip, turnstileToken: turnstileToken || null }),
});

export const completePasswordResetAction = defineAction({
  name: "password-reset.complete",
  public: true,
  openWhilePrivate: true,
  input: completePasswordResetInput,
  authorize: visitor,
  // The headers: an admin's link works only inside the admin IP allowlist (C-24).
  handler: async ({ token, password }, _scope, { ip }) =>
    completePasswordReset({ token, password, ip, headers: await headers() }),
});
