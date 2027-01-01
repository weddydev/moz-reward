"use client";

import { useEffect, useRef, useState } from "react";
import { leaveSheets } from "@/components/ui/sheet-history";
import { toast } from "@/components/ui/Toast";
import { endSession } from "@/lib/auth-sign-out";
import { useHydrated } from "@/lib/use-hydrated";
import { secondaryButtonClass } from "./AuthCard";
import { prepareDeviceClear } from "./clear-on-sign-out";
import { networkErrorMessage } from "./network";

/** The server answered but didn't end the session (429, 5xx): not the connection's fault, so not its words. */
const REFUSED_MESSAGE =
  "We couldn't sign you out, so you may still be signed in. Please wait a moment and try again.";

/** No answer says nothing about the session, so on a sign-out the usual words also say what that means. */
const unreachableMessage = (): string => `${networkErrorMessage()} You may still be signed in.`;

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
  // Signed out, the Back button can bring this signed-in page back from the browser's page cache as it was: leave it
  // again at once. A sign-out still under way when the page was left settles by itself (`endSession` has a time limit).
  const ended = useRef(false);
  // The phone's More sheet unmounts this button when it closes (Back, a swipe, a link), maybe mid sign-out.
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  useEffect(() => {
    const leave = (e: PageTransitionEvent): void => {
      if (e.persisted && ended.current) window.location.replace(to);
    };
    window.addEventListener("pageshow", leave);
    return () => {
      window.removeEventListener("pageshow", leave);
    };
  }, [to]);
  const signOut = (): void => {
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
    const clearDevice = prepareDeviceClear();
    void endSession().then(async (result) => {
      if (result !== "ended") {
        setBusy(false);
        const message = result === "refused" ? REFUSED_MESSAGE : unreachableMessage();
        // Said beside the button, or, with the button gone, in a toast that stays until it is answered.
        if (onScreen.current) setFailed(message);
        else toast(message, "error", { label: "Try again", onPress: signOut });
        return;
      }
      ended.current = true;
      await clearDevice();
      // From inside a sheet, its own history entry goes first (sheet-history.ts); nothing to do without one.
      await leaveSheets();
      window.location.assign(to);
    });
  };
  return (
    <>
      <button
        type="button"
        className={secondaryButtonClass}
        disabled={!hydrated}
        aria-disabled={pending || undefined}
        // For the E2E axe guard, which waits for no [data-hydrating] (see DeviceList).
        data-hydrating={hydrated ? undefined : ""}
        onClick={signOut}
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
