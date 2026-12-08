import {
  AUDIT_CATALOG,
  AUDIT_CATEGORIES,
  AUDIT_ENTITIES,
  type AuditCatalogEntry,
} from "@/lib/audit-catalog";
import { AUDIT_EXPORT_MAX_DAYS, AUDIT_EXPORT_MAX_ROWS } from "@/lib/audit-limits";
import type { AuditFilterNote } from "@/lib/audit-log";

/** The Audit log page's words and option lists (P2-15 plan §3, §10). Pure, so it is unit-tested. */

export type Option = { value: string; label: string; group?: string };

/** Every catalogue action, grouped by category (category order, then label); the select shows one <optgroup> each. */
export function actionOptions(): Option[] {
  const order = Object.keys(AUDIT_CATEGORIES);
  return Object.entries(AUDIT_CATALOG as Record<string, AuditCatalogEntry>)
    .map(([value, e]) => ({ value, e }))
    .sort(
      (a, b) =>
        order.indexOf(a.e.category) - order.indexOf(b.e.category) ||
        a.e.label.localeCompare(b.e.label, "en-GB"),
    )
    .map(({ value, e }) => ({ value, label: e.label, group: AUDIT_CATEGORIES[e.category] }));
}

const KNOWN_ENTITIES = new Set(AUDIT_ENTITIES);
/** A table name read as words ("shop_memberships" → "Shop memberships"); a name outside the catalogue shows as stored. */
export function entityLabel(entity: string): string {
  if (!KNOWN_ENTITIES.has(entity)) return entity;
  const words = entity.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const entityOptions = (): Option[] =>
  AUDIT_ENTITIES.map((e) => ({ value: e, label: entityLabel(e) }));

export const NOTE_TEXT: Record<AuditFilterNote, string> = {
  actor: "The actor wasn't a user id, so it was left out.",
  action: "That action isn't one we record, so it was left out.",
  entity: "That entity name isn't valid, so it was left out.",
  entityId: "Entity ids are up to 64 letters, digits, dots, colons, dashes or underscores.",
  dates: "A date wasn't valid, so the last 7 days are shown.",
  range: "The log shows at most 366 days at once; the start date was moved.",
};

export const EXPORT_LIMITS_TEXT = `Exports cover up to ${String(AUDIT_EXPORT_MAX_DAYS)} days and ${AUDIT_EXPORT_MAX_ROWS.toLocaleString("en-GB")} rows. Typed text is left out of the file.`;

export const EXPORT_REFUSALS: Record<string, string> = {
  denied: "That export was blocked. Please try again from this page.",
  stepup: "Please confirm it's you with your authenticator app, then export again.",
  limited: "You've exported 5 times in the last hour. Please try again later.",
  unavailable: "Exports are unavailable for a moment. Please try again shortly.",
  range: `Exports cover at most ${String(AUDIT_EXPORT_MAX_DAYS)} days. Narrow the date range and try again.`,
  rows: `That range holds more than ${AUDIT_EXPORT_MAX_ROWS.toLocaleString("en-GB")} rows. Narrow the filters and try again.`,
};

/** A meta value for the detail panel: text as is, everything else as compact JSON. */
export const metaValue = (v: unknown): string =>
  typeof v === "string" ? v : v === undefined ? "" : JSON.stringify(v);
