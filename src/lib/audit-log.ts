import { z } from "zod";
import { type AuditAction, isAuditAction } from "./audit-catalog";
import { addDays, daysBetween, londonDate, londonInstant } from "./time";

/**
 * The Audit log's filters, page cursor and export limits (P2-15, plan docs/phases/P2-15-plan.md §3; SECURITY §12).
 * Pure, shared by the page (URL), the server (queries) and the export (its step-up is bound to the canonical filter
 * string, design check MEDIUM 2). Filters hold ids, catalogue names and dates only: nothing a person types into
 * them can be personal data (an actor is a team member, "System" or a pasted user id; an entity id is id-shaped).
 */

export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_DEFAULT_DAYS = 7;
/** The viewer's widest range: every query stays inside at most 13 monthly partitions. */
export const AUDIT_MAX_VIEW_DAYS = 366;
export { AUDIT_EXPORT_MAX_DAYS, AUDIT_EXPORT_MAX_ROWS } from "./audit-limits";
/** `audit_actor_names` refuses more ids than this (design check LOW 5). */
export const AUDIT_ACTOR_NAMES_MAX = 50;
export const AUDIT_ENTITY_ID_MAX = 64;

export type AuditActorFilter = { kind: "any" } | { kind: "system" } | { kind: "user"; id: string };

export type AuditFilters = {
  actor: AuditActorFilter;
  action: AuditAction | null;
  entity: string | null;
  entityId: string | null;
  /** UK calendar days, inclusive (YYYY-MM-DD). */
  from: string;
  to: string;
};

/** What was dropped or changed while reading the filters (shown above the table). */
export type AuditFilterNote = "actor" | "action" | "entity" | "entityId" | "dates" | "range";

const UUID = z.uuid();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ENTITY = /^[a-z][a-z_]{0,39}$/;
const ENTITY_ID = new RegExp(`^[A-Za-z0-9._:-]{1,${String(AUDIT_ENTITY_ID_MAX)}}$`);

const validDay = (v: string | undefined): v is string =>
  v !== undefined &&
  DAY.test(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

const first = (v: string | string[] | undefined): string | undefined =>
  (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

export type AuditSearchParams = Record<string, string | string[] | undefined>;

/**
 * Reads the filters from the URL (or the export form). Anything malformed is dropped with a note, never an error:
 * dates default to the last 7 UK days; from after to is swapped; a range over `maxDays` keeps `to` and moves
 * `from` (note `range`).
 */
export function parseAuditFilters(
  params: AuditSearchParams,
  now: Date,
  maxDays: number = AUDIT_MAX_VIEW_DAYS,
): { filters: AuditFilters; notes: AuditFilterNote[] } {
  const notes: AuditFilterNote[] = [];
  // The page offers a team member / System select and a field for a pasted user id; the pasted id wins.
  const rawActor = first(params["actorId"]) ?? first(params["actor"]);
  let actor: AuditActorFilter = { kind: "any" };
  if (rawActor === "system") actor = { kind: "system" };
  else if (rawActor !== undefined) {
    if (UUID.safeParse(rawActor).success) actor = { kind: "user", id: rawActor.toLowerCase() };
    else notes.push("actor");
  }

  const rawAction = first(params["action"]);
  let action: AuditAction | null = null;
  if (rawAction !== undefined) {
    if (isAuditAction(rawAction)) action = rawAction;
    else notes.push("action");
  }

  const rawEntity = first(params["entity"]);
  let entity: string | null = null;
  if (rawEntity !== undefined) {
    if (ENTITY.test(rawEntity)) entity = rawEntity;
    else notes.push("entity");
  }

  const rawEntityId = first(params["entityId"]);
  let entityId: string | null = null;
  if (rawEntityId !== undefined) {
    if (ENTITY_ID.test(rawEntityId)) entityId = rawEntityId;
    else notes.push("entityId");
  }

  const today = londonDate(now);
  const rawFrom = first(params["from"]);
  const rawTo = first(params["to"]);
  if ((rawFrom !== undefined && !validDay(rawFrom)) || (rawTo !== undefined && !validDay(rawTo))) {
    notes.push("dates");
  }
  let to = validDay(rawTo) ? rawTo : today;
  let from = validDay(rawFrom) ? rawFrom : addDays(to, -(AUDIT_DEFAULT_DAYS - 1));
  if (daysBetween(from, to) < 0) [from, to] = [to, from];
  if (daysBetween(from, to) + 1 > maxDays) {
    from = addDays(to, -(maxDays - 1));
    notes.push("range");
  }
  return { filters: { actor, action, entity, entityId, from, to }, notes };
}

/** Whether the parameters name both days themselves, so the filters they give don't depend on today's date. */
export const auditRangeGiven = (params: AuditSearchParams): boolean =>
  validDay(first(params["from"])) && validDay(first(params["to"]));

/** Days covered, inclusive. */
export const auditRangeDays = (f: Pick<AuditFilters, "from" | "to">): number =>
  daysBetween(f.from, f.to) + 1;

/** The UTC instants of the range: from 00:00 UK time on `from` to (not including) 00:00 UK time after `to`. */
export function auditRangeBounds(f: Pick<AuditFilters, "from" | "to">): { start: Date; end: Date } {
  return {
    start: new Date(londonInstant(Date.parse(`${f.from}T00:00:00Z`))),
    end: new Date(londonInstant(Date.parse(`${addDays(f.to, 1)}T00:00:00Z`))),
  };
}

const actorParam = (a: AuditActorFilter): string =>
  a.kind === "any" ? "" : a.kind === "system" ? "system" : a.id;

/** The filters as URL parameters (empty ones left out), in a fixed order. */
export function auditFilterParams(f: AuditFilters): [string, string][] {
  const pairs: [string, string][] = [
    ["actor", actorParam(f.actor)],
    ["action", f.action ?? ""],
    ["entity", f.entity ?? ""],
    ["entityId", f.entityId ?? ""],
    ["from", f.from],
    ["to", f.to],
  ];
  return pairs.filter(([, v]) => v !== "");
}

/**
 * The one canonical spelling of a filter set: every key in a fixed order, empty values kept. The export's step-up
 * grant is bound to its SHA-256, so a grant for one set of filters can't export another (design check MEDIUM 2).
 */
export function canonicalAuditFilters(f: AuditFilters): string {
  return [
    `actor=${actorParam(f.actor)}`,
    `action=${f.action ?? ""}`,
    `entity=${f.entity ?? ""}`,
    `entityId=${f.entityId ?? ""}`,
    `from=${f.from}`,
    `to=${f.to}`,
  ].join("&");
}

/** The names of the filters in use (for the `admin.read` / `audit.export` meta: names only, never values). */
export function auditFilterNames(f: AuditFilters): string[] {
  const names: string[] = [];
  if (f.actor.kind !== "any") names.push(f.actor.kind === "system" ? "actor:system" : "actor");
  if (f.action) names.push("action");
  if (f.entity) names.push("entity");
  if (f.entityId) names.push("entityId");
  return names;
}

/** A page position: the last row's `at` (microseconds, UTC) and id. */
export type AuditCursor = { at: string; id: string };

const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const cursorShape = z.tuple([z.string().regex(CURSOR_AT), z.uuid()]);

export function encodeAuditCursor(c: AuditCursor): string {
  return Buffer.from(JSON.stringify([c.at, c.id]), "utf8").toString("base64url");
}

/** The cursor, or null for anything that isn't one we made (the page then starts at the top). */
export function decodeAuditCursor(raw: string | undefined): AuditCursor | null {
  if (!raw || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const parsed = cursorShape.safeParse(
      JSON.parse(Buffer.from(raw, "base64url").toString("utf8")),
    );
    if (!parsed.success) return null;
    const [at, id] = parsed.data;
    return Number.isNaN(Date.parse(at)) ? null : { at, id: id.toLowerCase() };
  } catch {
    return null;
  }
}
