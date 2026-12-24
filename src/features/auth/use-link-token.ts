import { useEffect, useState } from "react";
import { namesPagePart } from "@/lib/names-page-part";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { useHydrated } from "@/lib/use-hydrated";

/**
 * `waiting` until the browser has the page; `missing`: no fragment (a reload after it was read); `broken`: not a token
 * (`replaced`: opened over what the page showed, so whatever had the focus may be gone).
 */
export type LinkToken =
  | { kind: "waiting" }
  | { kind: "missing" }
  | { kind: "broken"; replaced: boolean }
  | { kind: "ready"; token: string };

const WAITING: LinkToken = { kind: "waiting" };

function readFragment(hash: string, replaced = false): LinkToken {
  const token = hash.slice(1);
  if (!token) return { kind: "missing" };
  return isInviteTokenShaped(token) ? { kind: "ready", token } : { kind: "broken", replaced };
}

/**
 * Takes the fragment out of the address bar, twice. At once, as this entry's own state, which Next's router lets
 * through without noticing. Then as a change of address the router does notice: it holds its own copy of the address,
 * token included, from the page's load, and writes it back to the address bar with its next update, such as a refresh
 * (KI-282). It listens only once its own effects have run, hence the moment between the two.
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
 * The token of an emailed link that ends in `#<token>` (P5-14): read once, in the browser only (a fragment reaches no
 * server, log or Referer), and kept in memory, never in the page. A second link opened in the same tab changes the
 * fragment without a load, so that one is read too, from the event's own address (the bar's may have moved on by then).
 * A link to a part of this page (the skip link) is left alone.
 */
export function useLinkToken(): LinkToken {
  const hydrated = useHydrated();
  const [link, setLink] = useState<LinkToken>(() =>
    typeof window === "undefined" ? WAITING : readFragment(window.location.hash),
  );
  useEffect(() => {
    if (window.location.hash) dropFragment();
    const onHash = (e: HashChangeEvent): void => {
      const { hash } = new URL(e.newURL);
      if (!hash || namesPagePart(hash)) return;
      setLink(readFragment(hash, true));
      dropFragment();
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
    };
  }, []);
  return hydrated ? link : WAITING;
}
