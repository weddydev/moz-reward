import { FLAG_STOP, flagEnvName, type FlagState, STORED_DECIDES_TOO } from "@/lib/flag-switches";

const word = (on: boolean): string => (on ? "on" : "off");

/** Not stopped in the database, so storing the stop still does something. */
const canStop = (flag: FlagState): boolean => (flag.stored ?? false) !== FLAG_STOP[flag.key];

/** Why a switch is locked or shows something else than what is stored; null when the stored value simply applies. */
export function flagNote(flag: FlagState): string | null {
  const stored = `The stored setting is ${word(flag.stored ?? false)}.`;
  if (flag.env === null) {
    if (flag.problem === null) return null;
    return flag.stored ? `${flag.problem} ${stored}` : flag.problem;
  }
  const name = `${flagEnvName(flag.key)}=${String(flag.env)}`;
  if (flag.problem !== null) return `${flag.problem} This server also sets ${name}. ${stored}`;
  if (flag.key === "broadcasts_paused")
    return `This server sets ${name}, but only the background worker sends broadcasts, and a setting of its own wins. ${
      canStop(flag) ? "You can still pause here." : "Remove it there to start again from here."
    }`;
  if (flag.key === "game_rewards" && canStop(flag))
    return flag.env
      ? `This server sets ${name}. Turning this off still stops new games from earning, but the background worker pays the bonuses already waiting, and if it has the same setting of its own it goes on paying them until that one is removed.`
      : `This server sets ${name}, so new games earn nothing. ${stored} Turning it off here also stops the background worker.`;
  if (flag.key === "game_rewards" && flag.env)
    return `This server sets ${name}, but nothing is paid for new games while the stored setting is off. Remove it there to use this switch.`;
  return `This server sets ${name}, which wins over this switch; change it there. ${stored}`;
}

/**
 * Locked: the environment decides, or it can't be turned on here (one left on can still be turned off). A stop that
 * would work is never locked: for the flags the database or the worker reads by the stored value, whatever this server
 * sets (security review, 24 Dec).
 */
export function flagLocked(flag: FlagState): boolean {
  if (STORED_DECIDES_TOO.has(flag.key) && canStop(flag)) return false;
  return flag.env !== null || (flag.problem !== null && flag.stored !== true);
}

/** What the switch itself shows: the value in effect when locked, the stored one when it can be pressed. */
export const flagChecked = (flag: FlagState): boolean =>
  flagLocked(flag) ? flag.on : (flag.stored ?? false);

export function FlagNote({ flag, id }: { flag: FlagState; id?: string }): React.JSX.Element | null {
  const note = flagNote(flag);
  return note === null ? null : (
    <p id={id} className="text-small text-ink-2" data-testid={`flag-note-${flag.key}`}>
      {note}
    </p>
  );
}
