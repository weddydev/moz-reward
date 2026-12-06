"use server";

import {
  BATCH_STATUS_INPUT,
  MARK_TAGS_INPUT,
  REGENERATE_BATCH_INPUT,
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
  readTagBatchStatuses,
  regenerateTagBatch,
  sendReplacement,
} from "@/server/services/tag-batches";

/**
 * Admin QR & NFC (P2-14, PRODUCT §16): the platform's admin owner and support make tag batches, mark tags shipped
 * or active, and close the shops' NFC replacement requests (C-129). Each is audited in its transaction and
 * rate-limited; limits fail closed (they write tags and print sheets). The page's status poll (P2-16) is the one
 * read here: unaudited operational metadata, its limit fails open.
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

/**
 * "Regenerate" a batch stuck generating for 10 minutes (P2-16, P2-C close code review L1): this admin becomes its
 * producer and a fresh job is queued, audited. 10 an hour per admin, failing closed like the other writes here.
 */
export const regenerateTagBatchAction = defineAction({
  name: "qr-nfc.regenerate",
  input: REGENERATE_BATCH_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 10, windowSec: 3_600, failMode: "closed" },
  handler: (input, scope, { ip }) => regenerateTagBatch(scope, input, ip),
});

/**
 * The page's poll while a batch is generating (P2-16, P2-C close code review L2): `{ id, status, readyAt }` of up
 * to 20 batches, no audit row (DECISIONS 6 Dec "P2-16 K: batch status read"). 60 a minute per admin, failing open
 * (a Redis outage skips the limit: the read writes nothing and discloses no shop data).
 */
export const tagBatchStatusAction = defineAction({
  name: "qr-nfc.batch-status",
  input: BATCH_STATUS_INPUT,
  authorize: (_input, p) => requireAdminRole([...TEAM], p),
  rateLimit: { max: 60, windowSec: 60, failMode: "open" },
  handler: (input, scope) => readTagBatchStatuses(scope, input),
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
