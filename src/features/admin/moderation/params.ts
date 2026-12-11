import { MODERATION_ITEM_KINDS, type ModerationItemKind } from "@/lib/moderation/policy";
import { decodeCursor, type PageCursor } from "@/lib/page-cursor";
import { QUEUE_TABS, type QueueTab } from "./view";

/**
 * The moderation page's URL parameters (P4-04 plan §4.2), untrusted text: each parses to a known value, anything
 * else is the default view (the open queue, every kind, first page), never an error. Server-only in practice (the
 * cursor uses Buffer).
 */

export type ModerationParams = {
  tab: QueueTab;
  kind: ModerationItemKind | null;
  status: "open" | "decided";
  breached: boolean;
  before: PageCursor | null;
  /** The Live offers tab's search (P3-06). */
  q: string | string[] | undefined;
};

const first = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

export function parseModerationParams(
  sp: Record<string, string | string[] | undefined>,
): ModerationParams {
  const tab = first(sp["tab"]) ?? "";
  const kind = first(sp["kind"]) ?? "";
  const status = first(sp["status"]) === "decided" ? "decided" : "open";
  return {
    tab: (QUEUE_TABS as readonly string[]).includes(tab) ? (tab as QueueTab) : "queue",
    kind: (MODERATION_ITEM_KINDS as readonly string[]).includes(kind)
      ? (kind as ModerationItemKind)
      : null,
    status,
    // Only open items can be past their review time.
    breached: status === "open" && first(sp["sla"]) === "breached",
    before: decodeCursor(sp["before"]),
    q: sp["q"],
  };
}
