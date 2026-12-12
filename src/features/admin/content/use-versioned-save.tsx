"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { CONTENT_SETTING_MESSAGES } from "@/lib/content-settings";

type SaveResult =
  | { ok: true; data: { version: string } }
  | {
      ok: false;
      error: { code?: string; message: string; fieldErrors?: Record<string, string[]> };
    };

/**
 * One editor card's save (P4-09 plan §5): it keeps the version the card opened on and sends it with every save, so a
 * change made elsewhere since then comes back as CONFLICT "Changed elsewhere" (the card then offers a reload) instead
 * of overwriting it. A successful save moves the card to the new version and refreshes the page (the card's `key` is
 * the version, so it opens again on the stored value). Any other refusal is said in the card's own words.
 *
 * One save at a time (P4-C close QA): a second Save or Enter while one is in flight, or after it succeeded but before
 * the page's refresh brings the new version, sends nothing (it would post the old rows again: a second toast and audit
 * row, and a new review chip without its id stored twice). The card shows as saving until that refresh lands.
 */
export function useVersionedSave(version: string | null): {
  saving: boolean;
  conflict: boolean;
  error: string | undefined;
  save: (send: (base: string | null) => Promise<SaveResult>, success: string) => Promise<boolean>;
  clearError: () => void;
} {
  const router = useRouter();
  const [base, setBase] = useState(version);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // The version the card was given when its save succeeded: until the refreshed page passes a different one, it waits.
  const [savedOn, setSavedOn] = useState<{ version: string | null } | null>(null);
  const awaitingRefresh = savedOn !== null && savedOn.version === version;
  // Synchronous lock: two submits in the same tick both see `saving` false.
  const busy = useRef(false);
  useEffect(() => {
    if (!awaitingRefresh) busy.current = false;
  }, [awaitingRefresh]);

  async function save(
    send: (base: string | null) => Promise<SaveResult>,
    success: string,
  ): Promise<boolean> {
    if (busy.current || awaitingRefresh) return false;
    busy.current = true;
    let saved = false;
    setSaving(true);
    setConflict(false);
    setError(undefined);
    try {
      const res = await send(base);
      if (res.ok) {
        saved = true;
        setSavedOn({ version });
        setBase(res.data.version);
        toast(success, "success");
        router.refresh();
        return true;
      }
      if (
        res.error.code === "CONFLICT" &&
        res.error.message === CONTENT_SETTING_MESSAGES.conflict
      ) {
        setConflict(true);
        return false;
      }
      const field = Object.values(res.error.fieldErrors ?? {})[0]?.[0];
      setError(res.error.code === "VALIDATION" && field ? field : res.error.message);
      return false;
    } catch {
      // Offline or a server error: the card keeps every edit for a retry.
      setError(networkErrorMessage());
      return false;
    } finally {
      setSaving(false);
      if (!saved) busy.current = false;
    }
  }

  return {
    saving: saving || awaitingRefresh,
    conflict,
    error,
    save,
    clearError: () => {
      setError(undefined);
    },
  };
}

/** The card's "Changed elsewhere" line with its reload, and any other refusal (both announced). */
export function SaveProblems({
  conflict,
  error,
  testId,
}: {
  conflict: boolean;
  error: string | undefined;
  testId: string;
}): React.JSX.Element | null {
  const router = useRouter();
  if (conflict) {
    return (
      <div
        role="alert"
        className="border-line flex flex-wrap items-center gap-3 rounded-xl border p-3"
        data-testid={`${testId}-conflict`}
      >
        <p className="text-small text-danger min-w-0 flex-1">{CONTENT_SETTING_MESSAGES.conflict}</p>
        <Button
          variant="ghost"
          size={46}
          celebrate={false}
          onClick={() => {
            router.refresh();
          }}
          data-testid={`${testId}-reload`}
        >
          Reload
        </Button>
      </div>
    );
  }
  if (error) {
    return (
      <p role="alert" className="text-small text-danger" data-testid={`${testId}-error`}>
        {error}
      </p>
    );
  }
  return null;
}
