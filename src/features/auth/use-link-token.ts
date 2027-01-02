import { isInviteTokenShaped } from "@/lib/staff-invite";
import { useLinkFragment } from "@/lib/use-link-fragment";

/**
 * `waiting` until the browser has the page; `missing`: no fragment (a reload after it was read); `broken`: not a token
 * (`replaced`: opened over what the page showed, so whatever had the focus may be gone).
 */
export type LinkToken =
  | { kind: "waiting" }
  | { kind: "missing" }
  | { kind: "broken"; replaced: boolean }
  | { kind: "ready"; token: string };

/** The token of an emailed link that ends in `#<token>` (P5-14), kept in memory, never in the page. */
export function useLinkToken(): LinkToken {
  const link = useLinkFragment((hash) => hash.slice(1));
  if (!link) return { kind: "waiting" };
  const token = link.value;
  if (!token) return { kind: "missing" };
  return isInviteTokenShaped(token)
    ? { kind: "ready", token }
    : { kind: "broken", replaced: link.replaced };
}
