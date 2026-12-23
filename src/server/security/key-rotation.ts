import "server-only";
import { createHmac } from "node:crypto";
import { derivePurposeKey, type Purpose, purposeKey } from "./keys";

/**
 * What a new `BLIND_INDEX_KEY` does to everything made with it (P5-14, SECURITY §7, RUNBOOK §62). Every purpose has a
 * line, so a new one can't be added without saying what a rotation does to it. `pnpm keys:rehash --dry-run` prints it.
 */
export type RotationEffect =
  /** `pnpm keys:rehash` makes the stored values again. */
  | "re-hashed"
  /** Stored values stay as they are; old and new ones don't match each other. */
  | "kept"
  /** Counters and open steps start again. */
  | "restarts"
  /** Things already handed out stop working; new ones work. */
  | "ends"
  /** Used on staging only. */
  | "staging only";

export const ROTATION: Record<Purpose, { effect: RotationEffect; note: string }> = {
  "blind-index": {
    effect: "re-hashed",
    note: "customer_profiles.phone_hash, made again from the sealed phone by this command; until then a search by phone misses the customer",
  },
  "email-key": {
    effect: "restarts",
    note: "sign-in limits, lockouts and waits by email address start again; an admin invite in progress repeats its two-step; account recoveries keep the value they were opened with",
  },
  "ip-hash": {
    effect: "kept",
    note: "audit rows and their export are never rewritten; IP hashes from before and after don't match each other",
  },
  "redeem-code": {
    effect: "ends",
    note: "reward and offer codes open at the deploy (15 minutes) stop working; the customer makes a new one",
  },
  "device-fp": {
    effect: "restarts",
    note: "device signals can't be made again; old rows expire after 90 days and the shared-device checks start again",
  },
  "device-ip": {
    effect: "restarts",
    note: "as device-fp; a device already flagged this month may be flagged a second time",
  },
  "weekly-unsubscribe": {
    effect: "ends",
    note: "unsubscribe links in weekly emails sent before the deploy answer that the link no longer works; the next email has a working one",
  },
  "demo-seed": {
    effect: "staging only",
    note: "the demo accounts keep their old sign-in details, which no longer match demo:credentials; staging can't be rotated until a step replaces them",
  },
  "shop-move-list": {
    effect: "staging only",
    note: "the moved-people list no longer opens; don't rotate between moz-shop-move export and forget",
  },
};

const LOOKUP_KEY_ID_LABEL = "moz-rewards/lookup-key-id/v1";

const idOf = (subkey: Buffer): string =>
  "k" + createHmac("sha256", subkey).update(LOOKUP_KEY_ID_LABEL).digest("hex").slice(0, 10);

/**
 * A short id of the phone lookup key, made from the key itself like a data key's (`keyIdOf`) but under its own label.
 * Not secret: `keys:rehash` prints it, so whoever rotates can see that a process has the new key.
 */
export const lookupKeyIdOf = (masterBase64: string): string =>
  idOf(derivePurposeKey(masterBase64, "blind-index"));

/** The id of the lookup key this process hashes phones with. */
export const lookupKeyId = (): string => idOf(purposeKey("blind-index"));
