"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePressDown } from "@/components/motion/press-down";
import { usePauseOffscreen } from "@/components/motion/usePauseOffscreen";
import { buttonClasses } from "@/components/ui/button-classes";
import {
  COOKIE_SETTINGS_EVENT,
  type ConsentChoice,
  consentCookie,
  parseConsent,
  umamiScriptAttributes,
} from "@/lib/consent";
import { cx } from "@/lib/cx";
import { COOKIE_NOTICE_PATH } from "@/lib/legal-paths";

/**
 * Umami's own off switch: its tracker reads this key before every send, so a "No thanks" stops the pageviews it
 * would record on later client-side navigations in the same visit (the script itself can't be unloaded).
 * Documented by Umami ("exclude my own visits"); DECISIONS 14 Dec "P5-B close: analytics withdrawal".
 */
const UMAMI_DISABLED = "umami.disabled";

/** Sets or clears Umami's switch; false when storage refuses (private mode, storage off). */
function setUmamiDisabled(disabled: boolean): boolean {
  try {
    if (disabled) window.localStorage.setItem(UMAMI_DISABLED, "1");
    else window.localStorage.removeItem(UMAMI_DISABLED);
    return true;
  } catch {
    return false;
  }
}

/** The page reload withdrawal falls back to; an object so a unit test can observe it (jsdom's is unforgeable). */
export const cookieNoticePage = {
  reload: (): void => {
    window.location.reload();
  },
};

function loadUmami(path: string, websiteId: string): void {
  setUmamiDisabled(false);
  if (document.querySelector("script[data-moz-analytics]")) return;
  const script = document.createElement("script");
  script.defer = true;
  for (const [k, v] of Object.entries(umamiScriptAttributes(path, websiteId)))
    script.setAttribute(k, v);
  script.setAttribute("data-moz-analytics", "");
  document.head.appendChild(script);
}

/**
 * `Button`'s orbit look and press in a plain `<button>`: the notice is in every page's first load, which can't afford
 * the ripple, sparks and lean an orbit button never uses (P5-14).
 */
function ChoiceButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null);
  usePressDown(ref);
  usePauseOffscreen(ref);
  return (
    <button
      ref={ref}
      type="button"
      className={buttonClasses({ variant: "orbit", size: 46 })}
      onClick={onClick}
    >
      <span className="m-txt">{children}</span>
    </button>
  );
}

/**
 * The cookie notice (P0-13; final copy P5-05, COMPLIANCE §2.8, §3) and the analytics loader. Umami is injected only after the
 * visitor allows it (AC5); "No thanks" is just as easy and is remembered. Not a modal: it never blocks the page,
 * sits above the home indicator. No animation.
 * P1-02: the server renders the notice when the request carries no choice, so its text paints with the page
 * (it was the landing's LCP element, late by a full hydration). The buttons are rendered in place but stay
 * `invisible` (no tap, no focus, no accessibility node) until React owns them, so a press is never lost and the
 * reserved space means nothing shifts when they appear. Without JavaScript that space says analytics stays off
 * (P5-05; it was an empty strip). Cookie settings (`COOKIE_SETTINGS_EVENT`, P5-05) shows the notice again with the
 * current choice and moves focus to it.
 */
/** Cookie choice as an external store: written by `decide`, which notifies subscribers. */
const CHANGED = "moz:consent-changed";
// Also re-read when the tab comes back: a choice made in another tab shows here too (P5-B close QA 7).
const subscribe = (notify: () => void): (() => void) => {
  window.addEventListener(CHANGED, notify);
  window.addEventListener("focus", notify);
  document.addEventListener("visibilitychange", notify);
  return () => {
    window.removeEventListener(CHANGED, notify);
    window.removeEventListener("focus", notify);
    document.removeEventListener("visibilitychange", notify);
  };
};
const readChoice = (): ConsentChoice | null => parseConsent(document.cookie);
const noSubscribe = (): (() => void) => () => undefined;

export function CookieNotice({
  path,
  websiteId,
  initialChoice,
}: {
  path: string;
  websiteId: string;
  /** The choice in this request's cookie (root layout), so server HTML and hydration agree. */
  initialChoice: ConsentChoice | null;
}): React.JSX.Element | null {
  const stored = useSyncExternalStore(subscribe, readChoice, () => initialChoice);
  // false in the server HTML and during hydration, true once React owns the buttons.
  const hydrated = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  const [reopened, setReopened] = useState(false);
  const choice = reopened ? null : stored;
  const region = useRef<HTMLElement>(null);
  // The control that reopened the notice (Cookie settings), so focus goes back to it after the choice.
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (stored === "granted") loadUmami(path, websiteId);
  }, [stored, path, websiteId]);

  useEffect(() => {
    const reopen = (): void => {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setReopened(true);
    };
    window.addEventListener(COOKIE_SETTINGS_EVENT, reopen);
    return () => {
      window.removeEventListener(COOKIE_SETTINGS_EVENT, reopen);
    };
  }, []);

  // Reopened from Cookie settings (a button far from the notice): focus moves to it, so a keyboard or screen
  // reader user lands on the choice.
  useEffect(() => {
    if (reopened) region.current?.focus();
  }, [reopened]);

  // Reopened only to check the choice: Esc closes it and keeps the stored choice (P5-B close QA 6).
  const dismiss = (): void => {
    setReopened(false);
    if (opener.current?.isConnected) opener.current.focus();
    opener.current = null;
  };

  const decide = (next: ConsentChoice): void => {
    document.cookie = consentCookie(next, window.location.protocol === "https:");
    setReopened(false);
    window.dispatchEvent(new Event(CHANGED));
    // The notice unmounts: focus returns to Cookie settings rather than falling to <body> (DESIGN §13).
    if (opener.current?.isConnected) opener.current.focus();
    opener.current = null;
    // Withdrawing consent stops collection at once: Umami's switch is set before its next send. Where storage
    // refuses and the tracker is already running, a reload is the only way to stop it (the new page loads no script).
    if (
      next === "denied" &&
      !setUmamiDisabled(true) &&
      document.querySelector("script[data-moz-analytics]")
    )
      cookieNoticePage.reload();
  };

  // While the notice shows, the same height (plus its 12 px gap) is reserved at the end of the page, so the
  // page's last lines (a policy nav, Cookie settings) can scroll clear of it (P5-B close design review M1). Until
  // measured (server HTML, before hydration, JavaScript off: QA 1) a fixed reserve above the notice's height:
  // under 20rem at 320 px, under 12rem from 640 px. The page also keeps a control that takes keyboard focus clear of
  // the notice, not under it (WCAG 2.4.11, P5-09), over the shells' own allowance for the dock.
  const [reserve, setReserve] = useState<number | null>(null);
  const open = choice === null;
  useEffect(() => {
    const el = region.current;
    if (!open || !el) return;
    const page = document.documentElement.style;
    const measure = (): void => {
      const height = el.offsetHeight + 12;
      setReserve(height);
      page.scrollPaddingBottom = `calc(var(--fixed-bottom) + ${String(height)}px)`;
    };
    measure();
    // Measured once in jsdom; every supported browser has the observer.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      page.scrollPaddingBottom = "";
    };
  }, [open]);

  if (!open) return null;
  return (
    <>
      <div
        aria-hidden="true"
        className={cx("shrink-0", reserve === null && "h-80 sm:h-48")}
        style={reserve === null ? undefined : { height: reserve }}
        data-cookie-notice-reserve=""
      />
      <section
        ref={region}
        tabIndex={-1}
        aria-label="Cookies"
        data-cookie-notice=""
        onKeyDown={(e) => {
          if (e.key === "Escape" && reopened && stored !== null) {
            e.preventDefault();
            dismiss();
          }
        }}
        className="bg-surface shadow-lift border-line fixed inset-x-3 z-40 mx-auto max-w-xl rounded-md border p-4"
        style={{ bottom: "var(--fixed-bottom)" }}
      >
        <p className="text-small">
          We use strictly necessary cookies to keep you signed in and device signals only to prevent
          fraud. With your OK, Umami counts visits (no ads, no tracking across sites). Read our{" "}
          <Link
            href={COOKIE_NOTICE_PATH}
            prefetch={false}
            className="font-semibold underline underline-offset-2"
          >
            Cookie Notice
          </Link>
          .
          {reopened && stored !== null ? (
            <>
              {" "}
              <span className="font-semibold" data-consent-current="">
                {stored === "granted" ? "Analytics is on." : "Analytics is off."}
              </span>
            </>
          ) : null}
        </p>
        {/* Scripting off, `<noscript>` holds an element (on, only text): its line takes the buttons' place. */}
        <div className="mt-3 [&>noscript:has(p)+div]:hidden">
          {hydrated ? null : (
            <noscript>
              <p className="text-small font-semibold" data-testid="consent-nojs">
                Without JavaScript, analytics stays off.
              </p>
            </noscript>
          )}
          <div
            className={cx("flex flex-wrap gap-2", !hydrated && "invisible")}
            data-consent-actions=""
          >
            <ChoiceButton
              onClick={() => {
                decide("granted");
              }}
            >
              Allow analytics
            </ChoiceButton>
            <ChoiceButton
              onClick={() => {
                decide("denied");
              }}
            >
              No thanks
            </ChoiceButton>
          </div>
        </div>
      </section>
    </>
  );
}
