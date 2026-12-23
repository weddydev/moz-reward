"use client";

import { useEffect, useRef, useState } from "react";
import { endSession } from "@/lib/auth-sign-out";
import { useHydrated } from "@/lib/use-hydrated";
import { secondaryButtonClass } from "./AuthCard";
import { clearAccountDataOnDevice } from "./clear-device";
import { networkErrorMessage } from "./network";

/** The server answered but didn't end the session (429, 5xx): not the connection's fault, so not its words. */
const REFUSED_MESSAGE =
  "We couldn't sign you out, so you may still be signed in. Please wait a moment and try again.";

export function SignOutButton({
  to = "/",
  label = "Sign out",
}: {
  to?: string;
  label?: string;
}): React.JSX.Element {
  // Disabled until React owns the page: a press before hydration would do nothing (P0-14).
  const hydrated = useHydrated();
  const [failed, setFailed] = useState<string | null>(null);
  // One sign-out at a time. `aria-disabled`, not `disabled`, while it runs: a disabled button loses keyboard focus,
  // and after a failure this is the button to press again. The ref stops a second press before the re-render.
  const sent = useRef(false);
  const [pending, setPending] = useState(false);
  const setBusy = (busy: boolean): void => {
    sent.current = busy;
    setPending(busy);
  };
  // It stays busy while the next page loads; coming back from the back-forward cache allows a new press.
  useEffect(() => {
    const reset = (e: PageTransitionEvent): void => {
      if (!e.persisted) return;
      sent.current = false;
      setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => {
      window.removeEventListener("pageshow", reset);
    };
  }, []);
  return (
    <>
      <button
        type="button"
        className={secondaryButtonClass}
        disabled={!hydrated}
        aria-disabled={pending || undefined}
        // For the E2E axe guard, which waits for no [data-hydrating] (see DeviceList).
        data-hydrating={hydrated ? undefined : ""}
        onClick={() => {
          if (sent.current) return;
          // A full page load (P0-12): nothing of the signed-in pages stays in the router cache. Requests and private
          // feedback queued offline (`clearQueue` empties both, P3-A close) go with the session, once it has really
          // ended: a sign-out that failed (offline) keeps them (security review M1 and its re-check, P1-C close). The
          // cached member card goes too, awaited before the page unloads (P1-14, design check H1), and the game's best
          // scores (P5-01, FOLLOWUPS L303).
          // `endSession` loads the plain auth client on press (P5-08 step D: no passkey client in the page's JS).
          // A sign-out that didn't end the session (offline, refused) stays on the page and says so (P5-C close): going
          // on as if signed out would leave a shared phone signed in without a word.
          setFailed(null);
          setBusy(true);
          void endSession().then(async (result) => {
            if (result !== "ended") {
              setBusy(false);
              setFailed(result === "refused" ? REFUSED_MESSAGE : networkErrorMessage());
              return;
            }
            await clearAccountDataOnDevice();
            window.location.assign(to);
          });
        }}
      >
        {label}
      </button>
      {failed ? (
        <p role="alert" className="text-danger text-sm" data-testid="sign-out-failed">
          {failed}
        </p>
      ) : null}
    </>
  );
}
