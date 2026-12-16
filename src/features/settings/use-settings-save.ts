"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { currentTrigger } from "@/components/ui/overlay-trigger";
import { toast } from "@/components/ui/Toast";
import { focusInvalid } from "@/lib/focus-invalid";

/** What every settings action returns (defineAction): data, or the words and the field that failed. */
export type ActionResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: { code?: string; message: string; fieldErrors?: Record<string, string[]> };
    };

/** The first message per field, flattened for the inline errors. */
export function firstErrors(
  fieldErrors: Record<string, string[]> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, messages] of Object.entries(fieldErrors ?? {})) {
    const first = messages[0];
    if (first) out[field] = first;
  }
  return out;
}

/**
 * One card's save (P2-05): calls the action, shows field errors inline (or the message as a toast when no field
 * is named), confirms with a toast and refreshes the server data. Resolves to `false` on a refusal, so the Button
 * neither rolls its label nor celebrates. A session that ended (UNAUTHENTICATED) sets `signedOut` instead of a toast:
 * the card then shows the message with a Sign in link back to the page (P3-D close QA Q3).
 */
export function useSettingsSave(): {
  busy: boolean;
  errors: Record<string, string>;
  /** Bumps on every failed save, so a field whose error didn't change still shakes again. */
  attempt: number;
  signedOut: boolean;
  clearError: (field: string) => void;
  save: <T>(call: () => Promise<ActionResult<T>>, done: string) => Promise<T | false>;
} {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const [signedOut, setSignedOut] = useState(false);

  async function save<T>(call: () => Promise<ActionResult<T>>, done: string): Promise<T | false> {
    // A card saves with a plain button, not a submit: the pressed button names the card whose fields may fail.
    const card = currentTrigger()?.closest("section");
    if (card) focusInvalid(card);
    setBusy(true);
    setSignedOut(false);
    try {
      const res = await call();
      if (!res.ok) {
        const fields = firstErrors(res.error.fieldErrors);
        setErrors(fields);
        setAttempt((n) => n + 1);
        if (res.error.code === "UNAUTHENTICATED") setSignedOut(true);
        else if (Object.keys(fields).length === 0) toast(res.error.message, "error");
        return false;
      }
      setErrors({});
      toast(done, "success");
      router.refresh();
      return res.data;
    } catch {
      toast("That didn't save. Check your connection and try again.", "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const clearError = (field: string): void => {
    setErrors((e) => {
      if (!(field in e)) return e;
      const { [field]: _gone, ...rest } = e;
      return rest;
    });
  };

  return { busy, errors, attempt, signedOut, clearError, save };
}
