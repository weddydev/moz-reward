"use server";

import { z } from "zod";
import { WEEKLY_UNSUBSCRIBE_COPY } from "@/lib/weekly-unsubscribe";
import { defineAction } from "@/server/actionTemplate";
import { publicScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { weeklyUnsubscribeByToken } from "@/server/services/weekly-unsubscribe";

/**
 * The confirm page's button (plan `docs/plans/weekly-unsubscribe.md` §6). The signed token is the only authority, so
 * anyone may press it, signed in or not; a signed-in caller acts as the token's owner, never as themselves (the
 * service mints the owner scope from the verified token). The service applies the limits (per IP for bad tokens,
 * per shop for good ones, both fail closed), so this action has none of its own.
 */
const LINK = publicScope("weekly email one-click unsubscribe: the signed token is the authority");

export const weeklyUnsubscribeAction = defineAction({
  name: "email.weekly-unsubscribe",
  public: true,
  openWhilePrivate: true,
  input: z.object({ token: z.string().max(200) }).strict(),
  authorize: () => Promise.resolve(LINK),
  handler: async ({ token }, _scope, { ip }): Promise<{ done: true }> => {
    if ((await weeklyUnsubscribeByToken(token, ip)) !== "done") {
      throw new AppError("NOT_FOUND", WEEKLY_UNSUBSCRIBE_COPY.invalid);
    }
    return { done: true };
  },
});
