"use client";

import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { COOKIE_SETTINGS_EVENT } from "@/lib/consent";
import { cx } from "@/lib/cx";

const noSubscribe = (): (() => void) => () => undefined;

const openCookieSettings = (): void => {
  window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT));
};

/**
 * "Cookie settings" (P5-05): shows the cookie notice again so the visitor can change the analytics choice
 * (`CookieNotice` listens for `COOKIE_SETTINGS_EVENT`). A button at the end of the Cookie Notice page and a link-styled
 * button in the site policy nav. Like the notice's own buttons it stays `invisible` (no tap, no focus) until React
 * owns it, so a press is never lost and nothing shifts when it appears; without JavaScript the page-end one says
 * analytics stays off in the space the button keeps (the nav one is the list's last item, so its reserved space shows no gap).
 */
export function CookieSettingsButton({
  appearance,
}: {
  appearance: "button" | "link";
}): React.JSX.Element {
  const hydrated = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  if (appearance === "link")
    return (
      <button
        type="button"
        onClick={openCookieSettings}
        className={cx(
          "hit-44 inline-flex min-h-11 cursor-pointer items-center underline underline-offset-2",
          !hydrated && "invisible",
        )}
        data-testid="cookie-settings-link"
      >
        Cookie settings
      </button>
    );
  return (
    <div className="relative">
      <Button
        variant="orbit"
        size={46}
        celebrate={false}
        onClick={openCookieSettings}
        className={cx(!hydrated && "invisible")}
        data-testid="cookie-settings"
      >
        Cookie settings
      </Button>
      {hydrated ? null : (
        <noscript>
          <p
            className="text-small absolute inset-0 flex items-center font-semibold"
            data-testid="cookie-settings-nojs"
          >
            Without JavaScript, analytics stays off.
          </p>
        </noscript>
      )}
    </div>
  );
}
