"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MARKETING_CATEGORIES } from "@/lib/notification-preferences";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import { setShopMarketing } from "@/server/services/membership";
import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/server/services/notification-inbox";
import { setNotificationCategory } from "@/server/services/notification-preferences";

/**
 * The notification inbox and its settings (P3-07; security design MUSTs 8, 14, 15). Server actions, so Next's Origin
 * check applies on top of the session; the user always comes from the session, never the input. Any signed-in account
 * has an inbox (staff and admins are customers too, PRODUCT §2). Every limit fails closed (503 + Retry-After;
 * SECURITY §6).
 */

/** Inbox writes per user per minute (opening rows, mark all read). */
const INBOX_WRITES = { max: 120, windowSec: 60 } as const;
/** Notification preference writes per user per minute (SECURITY §6). */
const PREFERENCE_WRITES = { max: 30, windowSec: 60 } as const;

const id = z.uuid().transform((v) => v.toLowerCase());

/** Opening a row marks it read. Another user's id answers NOT_FOUND, exactly like an unknown one. */
export const markNotificationReadAction = defineAction({
  name: "notifications.read",
  input: z.object({ id }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...INBOX_WRITES, failMode: "closed" },
  handler: (input, scope) => markNotificationRead(scope, input.id),
});

/** "Mark all read": the caller's own unread rows only. */
export const markAllNotificationsReadAction = defineAction({
  name: "notifications.read-all",
  input: z.object({}).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...INBOX_WRITES, failMode: "closed" },
  handler: (_input, scope) => markAllNotificationsRead(scope),
});

/** A global marketing category on or off, with its consent record (MUST 15). */
export const setNotificationCategoryAction = defineAction({
  name: "notifications.category",
  input: z.object({ category: z.enum(MARKETING_CATEGORIES), enabled: z.boolean() }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...PREFERENCE_WRITES, failMode: "closed" },
  handler: async (input, scope) => {
    const r = await setNotificationCategory(scope, input);
    return { enabled: r.preferences[input.category], changed: r.changed };
  },
});

/**
 * fix-qa-1212 Customer 6: the one-tap "Get offers" card (shop page, Offers page, Wallet). An opt-in only, recorded with source
 * `prompt` and the wording the card shows (`marketingConsentParts`, the same text and version as the join sheet's).
 * The card sends the version it showed; a stale one is refused like join's (CONFLICT), and so is a shop that isn't live.
 */
export const acceptShopMarketingAction = defineAction({
  name: "membership.marketing-prompt",
  input: z.object({ shopId: id, consentVersion: z.string().min(1).max(32) }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...PREFERENCE_WRITES, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx, afterCommit }) => {
    if (!tx) throw new Error("membership.marketing-prompt runs in a transaction");
    const result = await setShopMarketing(scope, input.shopId, true, tx, {
      source: "prompt",
      consentVersion: input.consentVersion,
    });
    afterCommit(() => {
      revalidatePath("/shops/[id]", "page");
      revalidatePath("/offers");
    });
    return result;
  },
});

/** One shop's "offers and news" opt-in, with its consent record (source `settings`, MUST 15). Current members only. */
export const setShopMarketingAction = defineAction({
  name: "membership.marketing",
  input: z.object({ shopId: id, optedIn: z.boolean() }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...PREFERENCE_WRITES, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx, afterCommit }) => {
    if (!tx) throw new Error("membership.marketing runs in a transaction");
    const result = await setShopMarketing(scope, input.shopId, input.optedIn, tx);
    afterCommit(() => {
      revalidatePath("/shops/[id]", "page");
    });
    return result;
  },
});
