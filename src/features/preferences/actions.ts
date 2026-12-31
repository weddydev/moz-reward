"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireOwnAccount } from "@/server/authz";
import { updateOwnPreferences } from "@/server/repos/profiles";
import { cardOwnerTag } from "@/server/services/member-qr";

/**
 * Saves the caller's display preferences (reduce motion, sounds) to their own customer profile; null clears a
 * choice. Any signed-in user may call it: an account without a customer profile (staff, admin) gets
 * `saved: false` and keeps the choice on the device only. The profile is found from the session, never from
 * the input: `owner` (the tag the page was given) can only stop a save. A tab still open from the account before
 * would otherwise write that person's choices to the profile of whoever signed in since (P5-14). Optional: pages
 * open across the deploy don't send it.
 */
export const savePreferences = defineAction({
  name: "preferences.save",
  input: z
    .object({
      reduceMotion: z.boolean().nullable(),
      soundOn: z.boolean().nullable(),
      owner: z.string().max(64).optional(),
    })
    .strict(),
  authorize: (_input, p) => requireOwnAccount(p),
  rateLimit: { max: 30, windowSec: 60, failMode: "open" },
  handler: async ({ owner, ...values }, { scope }) => {
    if (owner !== undefined && owner !== cardOwnerTag(scope.userId)) {
      return { saved: false, other: true };
    }
    return { saved: await updateOwnPreferences(scope, values), other: false };
  },
});
