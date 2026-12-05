"use server";

import { z } from "zod";
import { SLOT_CANCEL_INPUT, SLOT_PAYMENT_INPUT } from "@/lib/featured-slots";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import {
  cancelSlot,
  createSlot,
  editSlot,
  FEATURED_TEAM,
  recordSlotPayment,
} from "@/server/services/featured-slots";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";

/**
 * Featured slots (P3-13, PRODUCT §10, §16): admin owner and finance book, move and cancel a shop's slot and record its
 * payment by hand. The admin gate (requireAdminRole: MFA session, IP allowlist) names the roles; the service checks
 * the role again and the database is the wall behind both (RLS + `featured_slots_guard`, 0091). Limits fail closed
 * (money records and paid placement). A booking, move or cancel changes the feed, so its cache generation is dropped
 * after the service's transaction commits; a payment doesn't change what the feed shows.
 *
 * The booking and move inputs are loose ceilings here: the service parses them (its instants turn into dates) and
 * gives each field its own message.
 */

const text = (max: number) => z.string().max(max);
const SLOT_CREATE_RAW = z
  .object({ shopCode: text(32), startsAt: text(40), endsAt: text(40), requestId: text(40) })
  .strict();
const SLOT_EDIT_RAW = z.object({ slotId: text(40), startsAt: text(40), endsAt: text(40) }).strict();

const LIMIT = { max: 20, windowSec: 60, failMode: "closed" } as const;

export const createFeaturedSlotAction = defineAction({
  name: "featured.create",
  input: SLOT_CREATE_RAW,
  authorize: (_input, p) => requireAdminRole(FEATURED_TEAM, p),
  rateLimit: LIMIT,
  handler: async (input, scope, { ip, afterCommit }) => {
    const slot = await createSlot(scope, input, ip);
    afterCommit(bumpOffersFeed);
    return slot;
  },
});

export const editFeaturedSlotAction = defineAction({
  name: "featured.edit",
  input: SLOT_EDIT_RAW,
  authorize: (_input, p) => requireAdminRole(FEATURED_TEAM, p),
  rateLimit: LIMIT,
  handler: async (input, scope, { ip, afterCommit }) => {
    await editSlot(scope, input, ip);
    afterCommit(bumpOffersFeed);
    return { saved: true as const };
  },
});

export const cancelFeaturedSlotAction = defineAction({
  name: "featured.cancel",
  input: SLOT_CANCEL_INPUT,
  authorize: (_input, p) => requireAdminRole(FEATURED_TEAM, p),
  rateLimit: LIMIT,
  handler: async (input, scope, { ip, afterCommit }) => {
    await cancelSlot(scope, input, ip);
    afterCommit(bumpOffersFeed);
    return { cancelled: true as const };
  },
});

export const recordFeaturedPaymentAction = defineAction({
  name: "featured.payment",
  input: SLOT_PAYMENT_INPUT,
  authorize: (_input, p) => requireAdminRole(FEATURED_TEAM, p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (input, scope, { ip }) => {
    await recordSlotPayment(scope, input, ip);
    return { recorded: true as const };
  },
});
