"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { networkErrorMessage } from "@/features/auth/network";
import { useHydrated } from "@/lib/use-hydrated";
import { openOnSightAction } from "./actions";
import { MODERATION_PATH } from "./view";

/**
 * Removal on sight (P4-04 plan §4.2, D11): a moderator pastes a listing's or seller's link (or the bare id or code)
 * and gets its queue item, opened without a report (illegal items, COMPLIANCE §4); an item already open is reused.
 */
export function OpenByLink(): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [ref, setRef] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);

  async function open(): Promise<void> {
    setBusy(true);
    try {
      const res = await openOnSightAction({ ref: ref.trim() });
      if (!res.ok) {
        setError(res.error.fieldErrors?.["ref"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      router.push(`${MODERATION_PATH}/${res.data.itemId}`);
    } catch {
      setError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-2 sm:flex-row sm:items-start"
      data-testid="open-by-link"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && ref.trim()) void open();
      }}
    >
      <TextField
        label="Open by link"
        name="ref"
        hint="A listing's or seller's Marketplace link, to act without a report."
        value={ref}
        maxLength={400}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          setRef(e.target.value);
          setError(null);
        }}
        error={error ?? undefined}
        errorKey={tries}
        className="min-w-0 flex-1"
        data-testid="open-by-link-ref"
      />
      <Button
        type="submit"
        size={46}
        variant="ghost"
        className="sm:mt-1.5"
        celebrate={false}
        disabled={!hydrated || ref.trim() === ""}
        loading={busy}
        data-testid="open-by-link-go"
      >
        Open
      </Button>
    </form>
  );
}
