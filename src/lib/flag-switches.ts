/**
 * The platform's on/off switches as the admin sees them (fu-A-switches; FOLLOWUPS DR-02, P4-10 step C). Shared by the
 * cards on /admin/content and the service (`src/server/services/flags.ts`), so both mean the same by "stop" and "on".
 */

/** The flags an admin owner switches on the "Platform switches" card, in its order. */
export const PLATFORM_SWITCH_KEYS = [
  "marketplace",
  "game_rewards",
  "game_paused",
  "broadcasts_paused",
] as const;
export type PlatformSwitchKey = (typeof PLATFORM_SWITCH_KEYS)[number];

/**
 * The value that stops something. A stop is taken from any page, however old; the other direction is refused when the
 * flag changed since the page loaded, so nobody restarts what someone else has just stopped. For a pause the stop is
 * "on".
 */
export const FLAG_STOP = {
  ai_review_help: false,
  google_business_replies: false,
  game_rewards: false,
  game_paused: true,
  marketplace: false,
  broadcasts_paused: true,
  review_access: false,
} as const;
export type FlagSwitchKey = keyof typeof FLAG_STOP;

export const FLAG_STALE_MESSAGE =
  "Someone changed this switch after you opened the page. Check what it says now, then try again.";

export type FlagState = {
  key: FlagSwitchKey;
  /** The database's value; null when none was ever stored (read as off). */
  stored: boolean | null;
  /** This server's `FLAG_<KEY>` when it decides instead of the stored value, else null. */
  env: boolean | null;
  /** Why it can't be on here (a legal page missing or still a draft), whatever is stored or set; else null. */
  problem: string | null;
  /** What is in effect on this server; for the broadcast pause, which only the worker reads, the stored value. */
  on: boolean;
  /** The stored row's version (`updated_at`), sent back when turning it on; null without a row. */
  version: string | null;
};

/**
 * Flags someone else than the web server reads, by the stored value, so its environment alone doesn't settle them: the
 * database reads its own row when a game starts (`game_session_begin`: an environment "true" over a stored off pays
 * nothing), and only the worker, with an environment of its own, reads the broadcast pause. Stopping them in the
 * database works whatever this server's environment says.
 */
export const STORED_DECIDES_TOO: ReadonlySet<FlagSwitchKey> = new Set([
  "game_rewards",
  "broadcasts_paused",
]);

/**
 * What is in effect. A legal page that isn't live wins over everything, then the environment, then the stored value.
 * Game rewards are only called on when the stored value is on as well (`STORED_DECIDES_TOO`). The broadcast pause is
 * the stored value alone: this server never reads it, so its own setting must not hide a pause that works.
 */
export function flagInEffect(f: Omit<FlagState, "on" | "version">): boolean {
  if (f.problem !== null) return false;
  if (f.key === "broadcasts_paused") return f.stored === true;
  const on = f.env ?? f.stored ?? false;
  return STORED_DECIDES_TOO.has(f.key) ? on && f.stored === true : on;
}

/** The environment variable that overrides a flag (its name only; the page never shows anything else of it). */
export const flagEnvName = (key: FlagSwitchKey): string => `FLAG_${key.toUpperCase()}`;
