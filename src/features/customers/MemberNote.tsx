"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { MEMBER_NOTE_MAX } from "@/lib/customers";
import { saveMemberNoteAction } from "./actions";

/** Characters as people count them (an emoji is one), the same count the server and the database use. */
export const noteLength = (text: string): number => Array.from(text.trim()).length;

/**
 * The team's one note on a member (P2-03, reference d16): owner and staff, at most 300 characters. Saving an empty
 * note removes it. Internal only: the member never sees it, and the audit log records its length, not its words.
 */
export function MemberNote({
  shopId,
  membershipId,
  initial,
  updated,
}: {
  shopId: string;
  membershipId: string;
  initial: string;
  /** "Last saved 29 Nov 2026, 14:05", or null when there is no note yet. */
  updated: string | null;
}): React.JSX.Element {
  const [text, setText] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const length = noteLength(text);
  const over = length > MEMBER_NOTE_MAX;

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await saveMemberNoteAction({ shopId, membershipId, body: text });
      if (!res.ok) {
        setError(res.error.fieldErrors?.["body"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setError(undefined);
      setSaved(text.trim());
      setText(text.trim());
      toast(res.data.saved ? "Note saved." : "Note removed.", "success");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!over) void save();
      }}
    >
      <TextArea
        label="Note"
        hint={updated ?? "Only your team sees this."}
        rows={4}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
        error={over ? `Keep the note to ${String(MEMBER_NOTE_MAX)} characters.` : error}
        errorKey={tries}
        data-testid="customer-note"
      />
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            over ? "text-small text-danger tabular-nums" : "text-small text-ink-2 tabular-nums"
          }
          data-testid="customer-note-count"
        >
          {length} / {MEMBER_NOTE_MAX}
        </span>
        <Button
          type="submit"
          size={46}
          loading={busy}
          disabled={over || text.trim() === saved}
          data-testid="customer-note-save"
        >
          Save note
        </Button>
      </div>
    </form>
  );
}
