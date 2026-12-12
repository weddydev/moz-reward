"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { moveItem } from "./content-editor-model";

export type LabelRow = {
  /** Stable React key: the stored id or slug, or `new-<n>` for a row added in this edit. */
  key: string;
  label: string;
  /** Why this row can't be removed (e.g. "12 live listings"); the remove button is disabled and says so. */
  removeBlocked?: string | undefined;
};

/**
 * An ordered list of labels (Content settings categories and review chips, P4-09 plan §5): each row a text field with
 * move up, move down and remove; "Add" puts an empty row at the end. Built from the existing field and icon button
 * primitives; on a phone the row's buttons sit under its field.
 *
 * Keyboard focus never drops to the page (P4-C close, design review MEDIUM 4): after Remove, the field of the row that
 * took its place (or "Add" when it was the last row); after a move, the same arrow on the moved row, or its other
 * arrow when the move reached an end and disabled this one. A polite live line says what happened ("Moved Fashion to
 * position 3", "Removed Fashion").
 */
export function LabelList<R extends LabelRow>({
  rows,
  errors,
  errorKey,
  onRows,
  newRow,
  fieldLabel,
  addLabel,
  max,
  disabled,
  testId,
}: {
  rows: readonly R[];
  errors: readonly (string | undefined)[];
  errorKey: number;
  onRows: (rows: R[]) => void;
  newRow: () => R;
  fieldLabel: (i: number) => string;
  addLabel: string;
  max: number;
  disabled: boolean;
  testId: string;
}): React.JSX.Element {
  const base = useId();
  // The row "Add" just made takes focus (it mounts with autoFocus), so typing can start at once.
  const [added, setAdded] = useState<string | undefined>();
  const [said, setSaid] = useState("");
  const root = useRef<HTMLDivElement>(null);
  // Where focus goes once the new order has rendered: a row's part, or "Add" (`key` null).
  const focusNext = useRef<{ key: string | null; part: "label" | "up" | "down" } | null>(null);
  useEffect(() => {
    const want = focusNext.current;
    const el = root.current;
    if (!want || !el) return;
    focusNext.current = null;
    const target =
      want.key === null
        ? el.querySelector<HTMLElement>(`[data-testid="${testId}-add"]`)
        : ([...el.querySelectorAll<HTMLElement>("li[data-row-key]")]
            .find((li) => li.dataset["rowKey"] === want.key)
            ?.querySelector<HTMLElement>(`[data-testid="${testId}-${want.part}"]`) ?? null);
    target?.focus();
  });
  const move = (i: number, delta: -1 | 1, name: string): void => {
    const row = rows[i];
    if (!row) return;
    const to = i + delta;
    const atEnd = to === 0 || to === rows.length - 1;
    // The arrow just pressed is disabled at an end: focus its partner on the moved row.
    const part = delta < 0 ? (to === 0 ? "down" : "up") : atEnd ? "up" : "down";
    focusNext.current = { key: row.key, part };
    setSaid(`Moved ${name} to position ${String(to + 1)}`);
    onRows(moveItem(rows, i, delta));
  };
  const remove = (i: number, name: string): void => {
    const next = rows[i + 1];
    focusNext.current = next ? { key: next.key, part: "label" } : { key: null, part: "label" };
    setSaid(`Removed ${name}`);
    onRows(rows.filter((_, j) => j !== i));
  };
  return (
    <div ref={root} className="flex flex-col gap-3">
      <ol className="flex flex-col gap-3">
        {rows.map((row, i) => {
          const name = row.label.trim() || fieldLabel(i);
          const blockedId = `${base}-${row.key}-blocked`;
          return (
            <li
              key={row.key}
              data-row-key={row.key}
              className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-2"
              data-testid={`${testId}-row`}
            >
              <TextField
                className="min-w-0 flex-1"
                label={fieldLabel(i)}
                autoComplete="off"
                autoFocus={row.key === added}
                disabled={disabled}
                value={row.label}
                onChange={(e) => {
                  onRows(rows.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)));
                }}
                error={errors[i]}
                errorKey={errorKey}
                data-testid={`${testId}-label`}
              />
              <div className="flex flex-wrap items-center gap-1 sm:pt-1.5">
                <IconButton
                  icon={ArrowUp}
                  label={`Move ${name} up`}
                  disabled={disabled || i === 0}
                  onClick={() => {
                    move(i, -1, name);
                  }}
                  data-testid={`${testId}-up`}
                />
                <IconButton
                  icon={ArrowDown}
                  label={`Move ${name} down`}
                  disabled={disabled || i === rows.length - 1}
                  onClick={() => {
                    move(i, 1, name);
                  }}
                  data-testid={`${testId}-down`}
                />
                <IconButton
                  icon={Trash2}
                  label={`Remove ${name}`}
                  disabled={disabled || row.removeBlocked !== undefined}
                  aria-describedby={row.removeBlocked ? blockedId : undefined}
                  onClick={() => {
                    remove(i, name);
                  }}
                  data-testid={`${testId}-remove`}
                />
                {row.removeBlocked ? (
                  <span
                    id={blockedId}
                    className="text-small text-ink-2"
                    data-testid={`${testId}-in-use`}
                  >
                    {row.removeBlocked}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <div>
        <Button
          variant="ghost"
          size={46}
          celebrate={false}
          icon={<Icon icon={Plus} size={18} />}
          disabled={disabled || rows.length >= max}
          onClick={() => {
            const row = newRow();
            setAdded(row.key);
            onRows([...rows, row]);
          }}
          data-testid={`${testId}-add`}
        >
          {addLabel}
        </Button>
      </div>
      <p className="sr-only" aria-live="polite" data-testid={`${testId}-live`}>
        {said}
      </p>
    </div>
  );
}
