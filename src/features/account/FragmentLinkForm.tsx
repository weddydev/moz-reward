"use client";

import { useEffect, useRef, useState } from "react";
import { primaryButtonClass } from "@/features/auth/AuthCard";
import { type LinkFragment, parseLinkFragment } from "@/lib/link-fragment";
import { namesPagePart } from "@/lib/names-page-part";
import { useHydrated } from "@/lib/use-hydrated";

/** How long the download page waits before a second press may fetch the file again (one press = one download). */
const AGAIN_MS = 5_000;

/**
 * Takes the fragment out of the address bar, twice (KI-282): at once, under this entry's own state, which Next's router
 * doesn't notice; then, once the router listens (its effects run after the page's), as a change of address it does
 * notice. It holds its own copy of the address from the load, token included, and would write that back with its next
 * update, such as a refresh.
 */
function dropFragment(): void {
  const clean = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(window.history.state, "", clean);
  queueMicrotask(() => {
    if (window.location.pathname + window.location.search !== clean) return;
    window.history.replaceState(null, "", clean);
  });
}

/**
 * The form behind an emailed P2-13 link (account recovery confirm/cancel, the DSAR download). The link carries
 * `#<id>.<token>` in the fragment; on load the page reads it once, drops it from the address bar
 * (`history.replaceState`, so it isn't in history, a bookmark or a shared copy of the address) and keeps it only in
 * memory. Opening the link changes nothing: the token is sent only when the person presses the button, as a plain
 * form POST body (never a URL). A second press is ignored while one is on its way (a single-use token), and
 * `repeatable` (the download, whose answer is a file, so the page stays) allows another press after a while.
 * Without a usable fragment, `missing` shows instead (a reload after the fragment was dropped lands there too).
 */
export function FragmentLinkForm({
  action,
  idField,
  submitLabel,
  pendingLabel,
  pendingHint,
  repeatable = false,
  missing,
}: {
  action: string;
  idField: "recoveryId" | "requestId";
  submitLabel: string;
  pendingLabel: string;
  /** Shown under the button once pressed (the download: where the file goes). */
  pendingHint?: string;
  repeatable?: boolean;
  missing: React.ReactNode;
}): React.JSX.Element {
  // Read on the client, before the effect below drops the fragment; undefined in the server render and the
  // hydration render (useHydrated), so both agree, then the value read.
  const hydrated = useHydrated();
  const [read, setRead] = useState<LinkFragment | null | undefined>(() =>
    typeof window === "undefined" ? undefined : parseLinkFragment(window.location.hash),
  );
  const link = hydrated ? read : undefined;
  /** Another link was opened over the one the page came with. */
  const [replaced, setReplaced] = useState(false);
  const message = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const sent = useRef(false);
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Another link opened in the same tab changes only the fragment, without a load: it takes this one's place, ready
  // for its own press, or shows `missing` if it can't be used. A link to a part of this page (the skip link) is no such
  // link. The event's address is read, not the bar's, which may have moved on by the time the event arrives.
  useEffect(() => {
    if (window.location.hash) dropFragment();
    const onHash = (e: HashChangeEvent): void => {
      const { hash } = new URL(e.newURL);
      if (!hash || namesPagePart(hash)) return;
      setRead(parseLinkFragment(hash));
      setReplaced(true);
      dropFragment();
      clearTimeout(again.current);
      sent.current = false;
      setPending(false);
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
    };
  }, []);

  // Back after a refused POST restores this page from the back-forward cache: allow a new press.
  useEffect(() => {
    const reset = (e: PageTransitionEvent): void => {
      if (!e.persisted) return;
      sent.current = false;
      setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => {
      window.removeEventListener("pageshow", reset);
      clearTimeout(again.current);
    };
  }, []);

  // The message took the place of the form, focus and all: focused, it is also read out.
  useEffect(() => {
    if (replaced && link === null) message.current?.focus();
  }, [replaced, link]);

  if (link === null) {
    return (
      <div ref={message} tabIndex={-1} className="outline-none" data-testid="link-unusable">
        {missing}
      </div>
    );
  }
  return (
    <form
      method="post"
      action={action}
      className="grid gap-4"
      data-testid="link-form"
      data-ready={link ? "" : undefined}
      onSubmit={(e) => {
        if (!link || sent.current) {
          e.preventDefault();
          return;
        }
        sent.current = true;
        setPending(true);
        if (repeatable) {
          again.current = setTimeout(() => {
            sent.current = false;
            setPending(false);
          }, AGAIN_MS);
        }
      }}
    >
      {link ? (
        <>
          <input type="hidden" name={idField} value={link.id} />
          <input type="hidden" name="token" value={link.token} />
        </>
      ) : null}
      <button
        type="submit"
        className={primaryButtonClass}
        aria-disabled={!link || pending}
        data-testid="link-submit"
      >
        {pending ? pendingLabel : submitLabel}
      </button>
      {pendingHint ? (
        // A live region from the start (so it is announced), out of sight until it has something to say.
        <p
          className={pending ? "text-ink-2 text-sm" : "sr-only"}
          role="status"
          data-testid="link-pending-hint"
        >
          {pending ? pendingHint : ""}
        </p>
      ) : null}
    </form>
  );
}
