"use server";

import { defineAction } from "@/server/actionTemplate";
import { publicScope } from "@/server/authz/scope";
import { allowedCountries, demoModeForRequest } from "@/server/demo-mode";
import { lookupPostcode } from "@/server/integrations/postcodes";
import { submitApplication } from "@/server/services/registration";
import { applicationInput, joinPostcodeInput } from "./input";

/**
 * The public `/join` page's actions (P2-08, PRODUCT §15). Anonymous by design (`public`): the service's own checks
 * are the wall (30 attempts / 10 min / IP before validation and Turnstile; after the postcode check 5 / hour / IP
 * and 3 / 24 h / email; the database's one-per-email-per-day rule), and the public scope may only append an application and its confirmation mail (RLS, 0052). Signed-in
 * callers are treated the same: applying never touches their account.
 */
const VISITOR = publicScope("P2-08: the public /join page");
const visitor = (): Promise<typeof VISITOR> => Promise.resolve(VISITOR);

export const submitApplicationAction = defineAction({
  name: "registration.submit",
  public: true,
  input: applicationInput,
  authorize: visitor,
  handler: async ({ turnstileToken, ...input }, _scope, { ip }) =>
    submitApplication(input, {
      ip,
      turnstileToken: turnstileToken || null,
      // DI-01: the server decides the countries (demo mode on this request), never the form.
      countries: allowedCountries(await demoModeForRequest()),
    }),
});

export type JoinPostcodeAnswer =
  | { kind: "found"; postcode: string; centre: { lat: number; lng: number } }
  | { kind: "not_found" | "invalid" | "unavailable" };

export const findJoinPostcodeAction = defineAction({
  name: "registration.postcode",
  public: true,
  input: joinPostcodeInput,
  authorize: visitor,
  // Each miss can reach postcodes.io (cached a day); an applicant looks up a postcode a handful of times. A public
  // read: open when Redis is down (postcodes.io's own 3 s timeout still bounds it).
  rateLimit: { max: 60, windowSec: 60 * 10, failMode: "open" },
  handler: async ({ postcode }): Promise<JoinPostcodeAnswer> => {
    const r = await lookupPostcode(postcode);
    if (r.kind !== "found") return { kind: r.kind };
    return {
      kind: "found",
      postcode: r.result.postcode,
      centre: { lat: r.result.lat, lng: r.result.lng },
    };
  },
});
