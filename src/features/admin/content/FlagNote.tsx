import { flagEnvName, type FlagState } from "@/lib/flag-switches";

const word = (on: boolean): string => (on ? "on" : "off");

/** Why a switch is locked or shows something else than what is stored; null when the stored value simply applies. */
export function flagNote(flag: FlagState): string | null {
  const stored = `The stored setting is ${word(flag.stored ?? false)}.`;
  if (flag.env !== null) {
    const name = `${flagEnvName(flag.key)}=${String(flag.env)}`;
    if (flag.problem !== null) return `${flag.problem} This server also sets ${name}. ${stored}`;
    if (flag.on !== flag.env)
      return `This server sets ${name}, but nothing is paid while the stored setting is off. Remove it there to use this switch.`;
    return `This server sets ${name}, which wins over this switch; change it there. ${stored}`;
  }
  if (flag.problem !== null) return flag.stored ? `${flag.problem} ${stored}` : flag.problem;
  return null;
}

/** Locked: the environment decides, or it can't be turned on here (one left on can still be turned off). */
export const flagLocked = (flag: FlagState): boolean =>
  flag.env !== null || (flag.problem !== null && flag.stored !== true);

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
