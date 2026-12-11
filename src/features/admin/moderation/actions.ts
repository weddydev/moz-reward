"use server";

import {
  appealDecideInput,
  decideInput,
  ON_SIGHT_UNKNOWN,
  onSightInput,
  parseOnSightRef,
} from "@/lib/moderation/input";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { AppError } from "@/server/errors";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { decideAppeal, decideItem, openOnSight } from "@/server/services/moderation";
import { MODERATION_LIMITS } from "@/server/services/moderation-limits";

/**
 * P4-04 moderator actions (plan §4.2, D5, D10, D11): admin Owner and Moderator only (the service and the definers
 * check again). One transaction each: the definer, its side effects, the audit row and the notices job. 120
 * decisions a minute per admin, failing open (moderation keeps working when Redis doesn't; every decision is
 * audited). No step-up: moderation is routine work.
 */
const MODERATORS = ["owner", "moderator"] as const;
const DECISIONS = {
  max: MODERATION_LIMITS.decisionsPerMinute,
  windowSec: 60,
  failMode: "open",
} as const;
const bumpFeed = () => bumpMarketFeed();

export const decideModerationAction = defineAction({
  name: "admin-moderation.decide",
  input: decideInput,
  authorize: (_input, p) => requireAdminRole(MODERATORS, p),
  rateLimit: DECISIONS,
  transaction: true,
  handler: (input, scope, { tx, ip, afterCommit }) => {
    if (!tx) throw new Error("admin-moderation.decide runs in a transaction");
    return decideItem(scope, input, { tx, ip, afterCommit, bumpFeed });
  },
});

export const decideAppealAction = defineAction({
  name: "admin-moderation.appeal-decide",
  input: appealDecideInput,
  authorize: (_input, p) => requireAdminRole(MODERATORS, p),
  rateLimit: DECISIONS,
  transaction: true,
  handler: (input, scope, { tx, ip, afterCommit }) => {
    if (!tx) throw new Error("admin-moderation.appeal-decide runs in a transaction");
    return decideAppeal(scope, input, { tx, ip, afterCommit, bumpFeed });
  },
});

export const openOnSightAction = defineAction({
  name: "admin-moderation.on-sight",
  input: onSightInput,
  authorize: (_input, p) => requireAdminRole(MODERATORS, p),
  rateLimit: DECISIONS,
  transaction: true,
  handler: (input, scope, { tx, ip }) => {
    if (!tx) throw new Error("admin-moderation.on-sight runs in a transaction");
    const ref = parseOnSightRef(input.ref);
    if (!ref) throw new AppError("VALIDATION", ON_SIGHT_UNKNOWN, { ref: [ON_SIGHT_UNKNOWN] });
    return openOnSight(scope, ref, { tx, ip });
  },
});
