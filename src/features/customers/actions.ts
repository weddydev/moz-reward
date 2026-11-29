"use server";

import { defineAction } from "@/server/actionTemplate";
import { stepUpWithTotp } from "@/server/auth/step-up";
import { requireShopRole } from "@/server/authz";
import { AppError } from "@/server/errors";
import {
  type ExportRequestResult,
  type ExportState,
  issueExportDownload,
  readExportState,
  requestCustomerExport,
} from "@/server/services/customer-export";
import { type DirectoryResult, listCustomers, saveMemberNote } from "@/server/services/customers";
import { directoryInput, exportInput, noteInput, shopInput, stepUpInput } from "./input";

/**
 * The Customers page's actions (P2-03, PRODUCT §14). The caller's role in the shop comes from the session
 * (requireShopRole); the definers and RLS check it again. Owners and staff read the directory and write notes;
 * only owners step up and export (COMPLIANCE §2). Phone reveal is a route (`no-store` response):
 * /api/shops/[shopId]/customers/[membershipId]/phone. Admin roles have no shop role, so every action here refuses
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
  handler: (input, scope, { ip }): Promise<DirectoryResult> =>
    listCustomers(scope, {
      now: new Date(),
      segment: input.segment,
      sort: input.sort,
      q: input.q,
      after: input.after,
      limit: input.limit,
      ip,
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
 * The owner confirms it's them with their authenticator app before an export (5-minute, single-use grant bound
 * to this session and shop). Attempts count in the sign-in second-factor guard.
 */
export const stepUpForExportAction = defineAction({
  name: "customers.export-step-up",
  input: stepUpInput,
  authorize: async ({ shopId }, p) => ({
    scope: await requireShopRole(shopId, [...OWNER], p),
    sessionId: p?.sessionId,
  }),
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    await stepUpWithTotp({
      target: { sessionId, userId: scope.userId, shopId: scope.shopId, purpose: "customer-export" },
      code: input.code,
      ip,
    });
    return { confirmed: true };
  },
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
