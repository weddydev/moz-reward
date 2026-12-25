"use client";

import { BellRing } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { INBOX_SETTINGS_PATH } from "@/lib/notification-inbox";
import { explainerVisible, PUSH_ASK_KEY } from "@/lib/push-support";
import { useHydrated } from "@/lib/use-hydrated";
import { InstallSteps } from "./InstallSteps";
import { usePush } from "./use-push";

const readDismissed = (): boolean => {
  try {
    return window.localStorage.getItem(PUSH_ASK_KEY) === "dismissed";
  } catch {
    return false;
  }
};

/**
 * The push explainer (P3-07; PRODUCT §9): never on a first visit, only once the customer has points (the meaningful
 * moment), and never prompting by itself: the browser asks only after "Turn on notifications" is pressed. "Not now"
 * is remembered on this device and the card doesn't come back (push stays in Notifications → Settings). On iPhone in
 * a browser tab it shows the Add to Home Screen steps instead (iOS shows notifications only for installed apps).
 * Rendered after the page's own content, so appearing after hydration moves nothing above it.
 * `saidYes`: the member has just said yes to a shop's offers, the other meaningful moment: it shows without points and
 * despite an earlier "Not now" (they have just asked to be told), and "Not now" sends it away again.
 */
export function PushExplainer({
  hasPoints,
  saidYes = false,
}: {
  hasPoints: boolean;
  saidYes?: boolean;
}): React.JSX.Element | null {
  const { state, busy, message, turnOn } = usePush();
  const hydrated = useHydrated();
  const [dismissedNow, setDismissed] = useState(false);
  const [done, setDone] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  // It takes the place of the "Get offers" button just pressed, which is gone: the focus moves on to it.
  useEffect(() => {
    if (saidYes && document.activeElement === document.body)
      title.current?.focus({ preventScroll: true });
  }, [saidYes, hydrated]);
  // localStorage exists only in the browser: until hydrated the card counts as dismissed (it renders nothing).
  const dismissed = !hydrated || dismissedNow || (!saidYes && readDismissed());

  if (done)
    return (
      <p role="status" className="text-small text-ink-2" data-testid="push-explainer-done">
        Notifications are on. Change what you get in{" "}
        <TransitionLink
          href={INBOX_SETTINGS_PATH}
          className="text-gold-deep font-semibold underline underline-offset-4"
        >
          notification settings
        </TransitionLink>
        .
      </p>
    );
  if (!explainerVisible({ state, dismissed, hasPoints: hasPoints || saidYes })) return null;

  const notNow = (): void => {
    try {
      window.localStorage.setItem(PUSH_ASK_KEY, "dismissed");
    } catch {
      // Private mode: hidden for this visit only.
    }
    setDismissed(true);
  };
  const install = state === "needs-install";
  return (
    <Card
      className="flex flex-col gap-4 p-5"
      data-testid="push-explainer"
      aria-labelledby="push-explainer-title"
    >
      <div className="flex items-start gap-3">
        <span className="bg-champagne text-gold-deep grid size-11 shrink-0 place-items-center rounded-full">
          <Icon icon={BellRing} size={20} />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h2
            ref={title}
            tabIndex={-1}
            id="push-explainer-title"
            className="text-h3 shadow-none! outline-none!"
          >
            {install
              ? "Get notifications on this device"
              : saidYes
                ? "See offers as they arrive"
                : "Know when your gold arrives"}
          </h2>
          <p className="text-body text-ink-2">
            {install
              ? "iPhone and iPad show notifications only for apps on your home screen. Add Moz Rewards there in a few taps:"
              : saidYes
                ? "Turn on notifications and your phone tells you when a shop you've said yes to has an offer, never between 21:00 and 08:00 at the shop. Without them, offers wait in your inbox."
                : "We'll tell you when a shop adds your points or a reward is ready. Offers only come from shops you've said yes to, and never between 21:00 and 08:00 at the shop."}
          </p>
        </div>
      </div>
      {install ? <InstallSteps /> : null}
      {message ? (
        <p role="alert" className="text-small text-danger" data-testid="push-explainer-error">
          {message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {install ? null : (
          <Button
            // Under the shop page's gold "Request points" it stays the quieter one.
            variant={saidYes ? "orbit" : "molten"}
            loading={busy}
            onClick={() => {
              void turnOn().then((ok) => {
                if (ok) setDone(true);
              });
            }}
            data-testid="push-turn-on"
          >
            Turn on notifications
          </Button>
        )}
        <Button variant="ghost" onClick={notNow} disabled={busy} data-testid="push-not-now">
          Not now
        </Button>
      </div>
    </Card>
  );
}
