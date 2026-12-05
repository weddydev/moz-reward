"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import {
  saveSuggestionSettings,
  sendSuggestion,
  skipSuggestion,
} from "@/server/services/suggestions";
import { sendSuggestionInput, skipSuggestionInput, suggestionSettingsInput } from "./input";

/**
 * The Suggestions inbox actions (P3-10, PRODUCT §10 "Owner chooses Send / Edit and send / Skip", §14). The shop's
 * owner only: staff read the inbox but are refused here (FORBIDDEN), by the service and by RLS. Each runs in one
 * transaction with its audit row. Fails closed when Redis is down: a send reaches a customer.
 */

const owner = ({ shopId }: { shopId: string }, p: Parameters<typeof requireShopRole>[2]) =>
  requireShopRole(shopId, ["owner"], p);
const LIMIT = { max: 60, windowSec: 60, failMode: "closed" } as const;

const need = <T>(tx: T | undefined): T => {
  if (!tx) throw new Error("suggestion actions run in a transaction");
  return tx;
};

export const sendSuggestionAction = defineAction({
  name: "suggestions.send",
  input: sendSuggestionInput,
  authorize: owner,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ suggestionId, edit }, scope, { tx, ip }) =>
    sendSuggestion(scope, { suggestionId, edit, ip }, need(tx)),
});

export const skipSuggestionAction = defineAction({
  name: "suggestions.skip",
  input: skipSuggestionInput,
  authorize: owner,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ suggestionId }, scope, { tx, ip }) =>
    skipSuggestion(scope, { suggestionId, ip }, need(tx)),
});

export const saveSuggestionSettingsAction = defineAction({
  name: "suggestions.settings",
  input: suggestionSettingsInput,
  authorize: owner,
  rateLimit: { max: 30, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: ({ winbackDays, templates }, scope, { tx, ip }) =>
    saveSuggestionSettings(scope, { winbackDays, templates, ip }, need(tx)),
});
