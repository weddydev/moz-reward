"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { NOTE_MAX } from "@/lib/billing";
import { useHydrated } from "@/lib/use-hydrated";
import { addApplicationNoteAction } from "./actions";

export type ApplicationNoteView = {
  id: string;
  author: string;
  /** "3 Dec 2026, 14:05". */
  at: string;
  atIso: string;
  body: string;
};

/**
 * The team's notes on an application (P2-09, screen 20): oldest first, each with its author and time; any admin who
 * can read the application (owner, support, finance) adds one, up to 2,000 characters. Internal only: the
 * applicant never sees them, and the audit log records a note's length, not its words.
 */
export function ApplicationNotes({
  applicationId,
  notes,
}: {
  applicationId: string;
  notes: ApplicationNoteView[];
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  // The service counts UTF-16 units (String.length) after trimming; so does this.
  const length = text.trim().length;
  const over = length > NOTE_MAX;

  const add = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await addApplicationNoteAction({ applicationId, body: text });
      if (!res.ok) {
        setError(res.error.fieldErrors?.["body"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setText("");
      setError(undefined);
      toast("Note added.", "success");
      router.refresh();
    } catch {
      // Offline or a server error (CR-M1): the note text stays for a retry.
      setError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard
      title="Notes"
      description="Only the Moz Rewards team sees these."
      testId="application-notes"
    >
      {notes.length === 0 ? (
        <p className="text-body text-ink-2">No notes yet.</p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="application-note-list">
          {notes.map((n) => (
            <li
              key={n.id}
              className="border-line flex flex-col gap-1 border-b pb-3 last:border-b-0 last:pb-0"
              data-testid="application-note"
            >
              <p className="text-small text-ink-2">
                {n.author} · <time dateTime={n.atIso}>{n.at}</time>
              </p>
              <p className="text-body [overflow-wrap:anywhere] whitespace-pre-line">{n.body}</p>
            </li>
          ))}
        </ol>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!over && length > 0 && !busy) void add();
        }}
      >
        {/* Disabled until hydrated (KI-137): text typed into the server HTML would be wiped by hydration. */}
        <fieldset
          disabled={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
          className="contents"
        >
          <TextArea
            label="Add a note"
            rows={3}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(undefined);
            }}
            error={over ? `Notes can be up to ${String(NOTE_MAX)} characters.` : error}
            errorKey={tries}
            data-testid="application-note-input"
          />
          <div className="flex items-center justify-between gap-2">
            <span
              className={
                over ? "text-small text-danger tabular-nums" : "text-small text-ink-2 tabular-nums"
              }
            >
              {length} / {NOTE_MAX}
            </span>
            <Button
              type="submit"
              size={46}
              loading={busy}
              disabled={over || length === 0}
              data-testid="application-note-add"
            >
              Add note
            </Button>
          </div>
        </fieldset>
      </form>
    </SettingsCard>
  );
}
