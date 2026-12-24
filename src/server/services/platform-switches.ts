import "server-only";
import { type FlagState, PLATFORM_SWITCH_KEYS } from "@/lib/flag-switches";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { readFlagStates } from "./flags";
import { storedFlagsForRequest } from "./flags-request";

export type PlatformSwitches = { flags: FlagState[]; editable: boolean };

const READERS = new Set(["owner", "moderator"]);

/**
 * The "Platform switches" card on /admin/content (fu-A-switches): the Market, game rewards, and the two pauses. Owner
 * and moderator read it; only the owner may change one (`setFeatureFlag` and RLS decide again).
 */
// admin-scope: global configuration with no shop rows; reading it isn't an admin.read of anyone's data
export async function readPlatformSwitches(scope: AdminScope): Promise<PlatformSwitches> {
  if (!READERS.has(scope.role)) throw new AppError("FORBIDDEN");
  return {
    flags: await readFlagStates(PLATFORM_SWITCH_KEYS, await storedFlagsForRequest()),
    editable: scope.role === "owner",
  };
}
