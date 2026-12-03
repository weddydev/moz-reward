"use server";

import {
  MARK_TAGS_INPUT,
  SEND_REPLACEMENT_INPUT,
  TAG_BATCH_INPUT,
  TASK_INPUT,
} from "@/lib/nfc-tag";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import {
  cancelReplacement,
  completeReplacement,
  createTagBatch,
  markTagBatch,
  sendReplacement,
} from "@/server/services/tag-batches";

/**
 * Admin QR & NFC (P2-14, PRODUCT §16): the platform's admin owner and support make tag batches, mark tags shipped
 * or active, and close the shops' NFC replacement requests (C-129). Each is audited in its transaction and
 * rate-limited; limits fail closed (they write tags and print sheets).
 */

const TEAM = ["owner", "support"] as const;

export const createTagBatchAction = defineAction({
  name: "qr-nfc.batch",
  input: TAG_BATCH_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => createTagBatch(scope, input, ip),
});

export const markTagBatchAction = defineAction({
  name: "qr-nfc.mark",
  input: MARK_TAGS_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => markTagBatch(scope, input, ip),
});

export const sendReplacementAction = defineAction({
  name: "qr-nfc.replacement-sent",
  input: SEND_REPLACEMENT_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => sendReplacement(scope, input, ip),
});

export const completeReplacementAction = defineAction({
  name: "qr-nfc.replaced",
  input: TASK_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => completeReplacement(scope, input, ip),
});

export const cancelReplacementAction = defineAction({
  name: "qr-nfc.replacement-cancelled",
  input: TASK_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => cancelReplacement(scope, input, ip),
});
