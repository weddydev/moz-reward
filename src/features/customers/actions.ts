"use server";

import { stepUpProofOf } from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import { allowedCountries, demoModeForRequest } from "@/server/demo-mode";
import {
  type ExportRequestResult,
  type ExportState,
  issueExportDownload,
  readExportState,
  requestCustomerExport,
  stepUpForExport,
} from "@/server/services/customer-export";
import { type DirectoryResult, listCustomers, saveMemberNote } from "@/server/services/customers";
import { directoryInput, exportInput, noteInput, shopInput, stepUpInput } from "./input";

/**
 * The Customers page's actions (P2-03, PRODUCT §14). The caller's role in the shop comes from the session
 * (requireShopRole); the definers and RLS check it again. Owners and staff read the directory and write notes;
 * only owners step up and export (COMPLIANCE §2). Phone reveal is a route (`no-store` response):
 * `POST /api/customers/phone` (customer-routes.ts). Admin roles have no shop role, so every action here refuses
 * them (view-as-shop, P2-12, brings audited directory reads only).
 */

const TEAM = ["owner", "staff"] as const;
const OWNER = ["owner"] as const;

/** One page of the directory. Phone searches are limited and audited by the service. */
export const customerDirectoryAction = defineAction({
  name: "customers.directory",
  input: directoryInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, [...TEAM], p),
  rateLimit: { max: 120, windowSec: 60, failMode: "closed" },
  handler: async (input, scope, { ip }): Promise<DirectoryResult> =>
    listCustomers(scope, {
      now: new Date(),
      segment: input.segment,
      sort: input.sort,
      q: input.q,
      after: input.after,
      limit: input.limit,
      ip,
      phoneCountries: allowedCountries(await demoModeForRequest()),
    }),
});

export const saveMemberNoteAction = defineAction({
  name: "customers.note",
  input: noteInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, [...TEAM], p),
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) =>
    saveMemberNote(scope, { membershipId: input.membershipId, body: input.body, ip }),
});

/**
 * The owner confirms it's them (authenticator code or passkey, C-118) before an export (5-minute, single-use grant bound
 * to this session and shop). Attempts count in the sign-in second-factor guard.
 */
export const stepUpForExportAction = defineAction({
  name: "customers.export-step-up",
  input: stepUpInput,
  authorize: async ({ shopId }, p) => ({
    scope: await requireShopRole(shopId, [...OWNER], p),
    sessionId: p?.sessionId,
  }),
  handler: (input, { scope, sessionId }, { ip }) =>
    stepUpForExport(scope, { sessionId, proof: stepUpProofOf(input), ip }),
});

export const requestCustomerExportAction = defineAction({
  name: "customers.export",
  input: shopInput,
  authorize: async ({ shopId }, p) => ({
    scope: await requireShopRole(shopId, [...OWNER], p),
    sessionId: p?.sessionId,
  }),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (_input, { scope, sessionId }, { ip }): Promise<ExportRequestResult> =>
    requestCustomerExport(scope, { sessionId, ip }),
});

export const customerExportStateAction = defineAction({
  name: "customers.export-state",
  input: exportInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, [...OWNER], p),
  rateLimit: { max: 60, windowSec: 60, failMode: "open" },
  handler: (input, scope): Promise<ExportState> => readExportState(scope, input.exportId),
});

/** A one-time token the page POSTs to the download route (never put in a URL). */
export const customerExportTokenAction = defineAction({
  name: "customers.export-token",
  input: exportInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, [...OWNER], p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope) => issueExportDownload(scope, input.exportId),
});
