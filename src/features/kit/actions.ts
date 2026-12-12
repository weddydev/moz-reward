"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import { prepareKitFiles, requestTagReplacement, retryKitFile } from "@/server/services/shop-kit";
import { kitFileInput, kitShopInput, tagReplacementInput } from "./input";

/**
 * The QR & NFC kit page's actions (P2-06, PRODUCT §14). The kit is the whole team's (owner and staff: the
 * route's roles, DECISIONS 12 Nov); asking for a replacement tag is the owner's (DECISIONS 1 Dec "P2-06 step
 * B"), checked again by the service and by RLS (nfc_tags_owner_request, admin_tasks_owner_request).
 */

export const prepareKitAction = defineAction({
  name: "kit.prepare",
  input: kitShopInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  // The page asks while a file is being prepared (a few polls); this only stops a runaway client.
  rateLimit: { max: 60, windowSec: 60 * 10, failMode: "open" },
  handler: (_input, scope) => prepareKitFiles(scope),
});

/**
 * A failed file's Try again (fix-qa-1212 M6): the service re-checks that it failed and isn't ready, allows one
 * retry per failed job and has its own fail-closed limit per user and per shop (FILE_RETRY_MAX / 10 min).
 */
export const retryKitAction = defineAction({
  name: "kit.retry",
  input: kitFileInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  rateLimit: { max: 30, windowSec: 60 * 10, failMode: "closed" },
  handler: ({ kind }, scope) => retryKitFile(scope, kind),
});

export const requestTagReplacementAction = defineAction({
  name: "kit.tag_replacement",
  input: tagReplacementInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner"], p),
  rateLimit: { max: 20, windowSec: 60 * 10, failMode: "closed" },
  handler: ({ tagId }, scope, { ip }) => requestTagReplacement(scope, tagId, ip),
});
