"use client";

import { useState } from "react";
import { endSession } from "@/lib/auth-sign-out";
import { useHydrated } from "@/lib/use-hydrated";
import { secondaryButtonClass } from "./AuthCard";
import { clearAccountDataOnDevice } from "./clear-device";
import { networkErrorMessage } from "./network";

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
  return (
    <>
      <button
        type="button"
        className={secondaryButtonClass}
        disabled={!hydrated}
        // For the E2E axe guard, which waits for no [data-hydrating] (see DeviceList).
        data-hydrating={hydrated ? undefined : ""}
        onClick={() => {
          // A full page load (P0-12): nothing of the signed-in pages stays in the router cache. Requests and private
          // feedback queued offline (`clearQueue` empties both, P3-A close) go with the session, once it has really
          // ended: a sign-out that failed (offline) keeps them (security review M1 and its re-check, P1-C close). The
          // cached member card goes too, awaited before the page unloads (P1-14, design check H1), and the game's best
          // scores (P5-01, FOLLOWUPS L303).
          // `endSession` loads the plain auth client on press (P5-08 step D: no passkey client in the page's JS).
          // A sign-out that didn't end the session (offline, refused) stays on the page and says so (P5-C close): going
          // on as if signed out would leave a shared phone signed in without a word.
          setFailed(null);
          void endSession().then(async (ended) => {
            if (!ended) {
              setFailed(networkErrorMessage());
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
