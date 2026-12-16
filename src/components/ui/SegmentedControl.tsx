"use client";

import { LiquidChoice } from "./LiquidChoice";

/**
 * Segmented control (PD-05; DESIGN §6.3, §7.4): a short single choice drawn as a liquid choice: the selection
 * is a drop of liquid gold that pours to the new segment; arrow keys move and select, with a roving tabindex.
 * Controlled. Same API as before PD-05.
 */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  errorId,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string; detail?: string; disabled?: boolean }>;
  value: T;
  onChange: (value: T) => void;
  /** The id of the error shown for this choice, while there is one. */
  errorId?: string | undefined;
}): React.JSX.Element {
  // The reference's liquid choice, sparks included (C-93, human 25 Nov: every liquid blob sparks as it settles).
  return (
    <LiquidChoice
      label={label}
      options={options}
      value={value}
      onChange={onChange}
      describedBy={errorId}
      invalid={errorId !== undefined}
    />
  );
}
