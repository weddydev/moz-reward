"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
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
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col gap-3">
        {rows.map((row, i) => {
          const name = row.label.trim() || fieldLabel(i);
          const blockedId = `${base}-${row.key}-blocked`;
          return (
            <li
              key={row.key}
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
                    onRows(moveItem(rows, i, -1));
                  }}
                  data-testid={`${testId}-up`}
                />
                <IconButton
                  icon={ArrowDown}
                  label={`Move ${name} down`}
                  disabled={disabled || i === rows.length - 1}
                  onClick={() => {
                    onRows(moveItem(rows, i, 1));
                  }}
                  data-testid={`${testId}-down`}
                />
                <IconButton
                  icon={Trash2}
                  label={`Remove ${name}`}
                  disabled={disabled || row.removeBlocked !== undefined}
                  aria-describedby={row.removeBlocked ? blockedId : undefined}
                  onClick={() => {
                    onRows(rows.filter((_, j) => j !== i));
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
    </div>
  );
}
