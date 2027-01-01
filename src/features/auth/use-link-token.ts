import { useEffect, useState } from "react";
import { takeLinkFragment } from "@/lib/link-fragment";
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
 * The token of an emailed link that ends in `#<token>` (P5-14): read once, in the browser only (a fragment reaches no
 * server, log or Referer), and kept in memory, never in the page. A second link opened in the same tab changes the
 * fragment without a load, so that one is read too (`takeLinkFragment`).
 */
export function useLinkToken(): LinkToken {
  const hydrated = useHydrated();
  const [link, setLink] = useState<LinkToken>(() =>
    typeof window === "undefined" ? WAITING : readFragment(window.location.hash),
  );
  useEffect(
    () =>
      takeLinkFragment((hash) => {
        setLink(readFragment(hash, true));
      }),
    [],
  );
  return hydrated ? link : WAITING;
}
