"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { clearAccountDataOnDevice } from "@/features/auth/clear-device";
import { withNetworkGuard } from "@/features/auth/network";
import { authClient } from "@/lib/auth-client";
import { useHydrated } from "@/lib/use-hydrated";
import { deleteMyAccountAction } from "./actions";

/** Where the browser goes once the account is gone (a full page load: no signed-in page stays in memory). */
export const DELETED_PATH = "/delete-account/done";

/**
 * The deletion confirm's button (P5-01 plan §2; PRODUCT §17): a required "I understand" tick, then Delete my account.
 * Nothing but the tick goes to the server. A stale sign-in (over 15 minutes) or any refusal shows the service's
 * message; a stale one also brings back the fresh sign-in panel (`onReauth`). On success every session is already
 * gone: this device forgets what the account left on it (queues, cached card, game scores), the sign-out POST lets
 * the proxy clear the HTTP cache (`Clear-Site-Data`), and the page loads the "being deleted" page.
 */
export function DeleteAccountForm({
  onReauth,
}: {
  onReauth?: (() => void) | undefined;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const busy = useRef(false);
  const [understood, setUnderstood] = useState(false);
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    if (busy.current) return;
    if (!understood) {
      setMissing(true);
      return;
    }
    busy.current = true;
    setPending(true);
    setError(null);
    const res = await withNetworkGuard(() => deleteMyAccountAction({ understood: true }));
    if (!res.ok) {
      busy.current = false;
      setPending(false);
      setError(res.message);
      return;
    }
    if (!res.value.ok) {
      busy.current = false;
      setPending(false);
      if (res.value.error.code === "REAUTH_REQUIRED") onReauth?.();
      setError(res.value.error.message);
      return;
    }
    await clearAccountDataOnDevice();
    // The session is already gone: sign-out expires the dead auth cookies and the proxy adds Clear-Site-Data.
    await authClient.signOut().catch(() => undefined);
    // A full page load on purpose: no signed-in page may stay in the router's memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(DELETED_PATH);
  }

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid="delete-form"
    >
      <Checkbox
        label="I understand that my account and any unredeemed rewards will be deleted, and that this can't be undone."
        checked={understood}
        onCheckedChange={(v) => {
          setUnderstood(v);
          if (v) setMissing(false);
        }}
        error={missing ? "Tick the box to confirm you understand." : undefined}
      />
      <div>
        <Button
          type="submit"
          variant="destructive"
          loading={pending}
          disabled={!hydrated}
          data-testid="delete-confirm"
        >
          Delete my account
        </Button>
      </div>
      <p role="alert" className="text-danger text-body empty:sr-only" data-testid="delete-error">
        {error ?? ""}
      </p>
    </form>
  );
}

/**
 * The confirm's last part: the button while the sign-in is recent, else (or once the server says it isn't) the fresh
 * sign-in panel, passed in from the page so its email stays server-read.
 */
export function DeleteStep({
  fresh,
  signInAgain,
}: {
  fresh: boolean;
  signInAgain: React.ReactNode;
}): React.JSX.Element {
  const [stale, setStale] = useState(!fresh);
  if (stale) return <>{signInAgain}</>;
  return (
    <DeleteAccountForm
      onReauth={() => {
        setStale(true);
      }}
    />
  );
}
