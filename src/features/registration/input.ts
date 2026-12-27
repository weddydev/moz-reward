import { z } from "zod";
import { pointInput } from "@/lib/geo-input";
import { APPLICATION_LIMITS, PLAN_CHOICES } from "@/lib/registration-fields";

/**
 * The `/join` actions' inputs (P2-08). Shape and length only: the service checks every rule and answers with all
 * the bad fields at once (src/lib/registration.ts). A bit of headroom over each limit so "too long" gets the
 * field's own message rather than a schema error.
 */
const text = (max: number) => z.string().max(max + 20);

export const applicationInput = z
  .object({
    submissionId: z.uuid(),
    /** DI-01: sent only while the form offers a choice; the service checks it against the request's countries. */
    country: z.string().max(8).optional(),
    businessName: text(APPLICATION_LIMITS.businessName),
    tradingName: text(APPLICATION_LIMITS.tradingName),
    category: z.string().max(40),
    ownerName: text(APPLICATION_LIMITS.ownerName),
    email: text(APPLICATION_LIMITS.email),
    phone: text(APPLICATION_LIMITS.phone),
    addressLine1: text(APPLICATION_LIMITS.addressLine),
    addressLine2: text(APPLICATION_LIMITS.addressLine),
    town: text(APPLICATION_LIMITS.town),
    postcode: text(APPLICATION_LIMITS.postcode),
    pin: pointInput.nullable(),
    googleBusinessLink: text(APPLICATION_LIMITS.googleBusinessLink),
    // Outside the UK a company number may be up to 30 characters (DI-01), the UK's own rule is 8.
    companiesHouseNumber: text(APPLICATION_LIMITS.companyNumberOutsideUk),
    plan: z.enum(PLAN_CHOICES),
    termsAccepted: z.boolean(),
    /**
     * The Shop Terms version the page showed (P5-05, C-132); the service compares it with the current one. Optional:
     * a page opened before a deploy may not send it, and must hear "the terms changed", not a general error.
     */
    termsVersion: z.string().max(40).optional(),
    turnstileToken: z.string().max(4096),
  })
  .strict();

export const joinPostcodeInput = z.object({ postcode: z.string().max(16) }).strict();
