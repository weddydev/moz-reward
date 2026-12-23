import { describe, expect, it } from "vitest";
import {
  AUDIT_EXPORT_MAX_DAYS,
  AUDIT_MAX_VIEW_DAYS,
  auditFilterNames,
  auditFilterParams,
  auditRangeBounds,
  auditRangeDays,
  auditRangeGiven,
  canonicalAuditFilters,
  decodeAuditCursor,
  encodeAuditCursor,
  parseAuditFilters,
} from "./audit-log";
import { exportAuditMeta, freeTextPlaceholder, maskFreeText, viewerAuditMeta } from "./audit-mask";

const NOW = new Date("2026-12-04T12:00:00Z");
const USER = "0190a3c4-0000-7000-8000-00000000000a";

describe("[P2-15] audit log filters", () => {
  it("defaults to the last 7 UK days and nothing else", () => {
    const { filters, notes } = parseAuditFilters({}, NOW);
    expect(filters).toEqual({
      actor: { kind: "any" },
      action: null,
      entity: null,
      entityId: null,
      from: "2026-11-28",
      to: "2026-12-04",
    });
    expect(notes).toEqual([]);
    expect(auditRangeDays(filters)).toBe(7);
  });

  it("[P5-14] the page's own parameters name both days, so the filters stay the same across UK midnight", () => {
    const before = new Date("2026-12-04T23:59:59Z");
    const after = new Date("2026-12-05T00:00:01Z");
    const params = Object.fromEntries(auditFilterParams(parseAuditFilters({}, before).filters));
    expect(auditRangeGiven(params)).toBe(true);
    const read = (now: Date) => canonicalAuditFilters(parseAuditFilters(params, now).filters);
    expect(read(after)).toBe(read(before));
    for (const missing of [
      {},
      { from: "2026-12-01" },
      { to: "2026-12-01" },
      { from: "x", to: "y" },
    ])
      expect(auditRangeGiven(missing)).toBe(false);
  });

  it("reads every filter; system and a pasted user id as the actor", () => {
    const { filters } = parseAuditFilters(
      {
        actor: USER.toUpperCase(),
        action: "shop.suspend",
        entity: "shop",
        entityId: "abc-123",
        from: "2026-11-01",
        to: "2026-11-30",
      },
      NOW,
    );
    expect(filters).toEqual({
      actor: { kind: "user", id: USER },
      action: "shop.suspend",
      entity: "shop",
      entityId: "abc-123",
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(parseAuditFilters({ actor: "system" }, NOW).filters.actor).toEqual({ kind: "system" });
    expect(parseAuditFilters({ actor: "system", actorId: USER }, NOW).filters.actor).toEqual({
      kind: "user",
      id: USER,
    });
  });

  it("drops what isn't an id, a catalogue name or a date, with a note (never an error)", () => {
    const { filters, notes } = parseAuditFilters(
      {
        actor: "jo@example.com",
        action: "drop table",
        entity: "Shops; --",
        entityId: "x".repeat(65),
        from: "2026-02-30",
      },
      NOW,
    );
    expect(filters.actor).toEqual({ kind: "any" });
    expect(filters.action).toBeNull();
    expect(filters.entity).toBeNull();
    expect(filters.entityId).toBeNull();
    expect(filters.from).toBe("2026-11-28");
    expect(notes).toEqual(["actor", "action", "entity", "entityId", "dates"]);
    expect(parseAuditFilters({ entityId: "x".repeat(64) }, NOW).filters.entityId).toHaveLength(64);
  });

  it("swaps a reversed range and caps it at 366 days (view) and 92 days (export)", () => {
    expect(parseAuditFilters({ from: "2026-12-01", to: "2026-11-01" }, NOW).filters).toMatchObject({
      from: "2026-11-01",
      to: "2026-12-01",
    });
    const at366 = parseAuditFilters({ from: "2025-12-04", to: "2026-12-04" }, NOW);
    expect(auditRangeDays(at366.filters)).toBe(366);
    expect(at366.notes).toEqual([]);
    const at367 = parseAuditFilters({ from: "2025-12-03", to: "2026-12-04" }, NOW);
    expect(auditRangeDays(at367.filters)).toBe(AUDIT_MAX_VIEW_DAYS);
    expect(at367.filters.from).toBe("2025-12-04");
    expect(at367.notes).toEqual(["range"]);
    const exp92 = parseAuditFilters({ from: "2026-09-04", to: "2026-12-04" }, NOW, 92);
    expect(auditRangeDays(exp92.filters)).toBe(92);
    expect(exp92.notes).toEqual([]);
    const exp93 = parseAuditFilters({ from: "2026-09-03", to: "2026-12-04" }, NOW, 92);
    expect(auditRangeDays(exp93.filters)).toBe(AUDIT_EXPORT_MAX_DAYS);
    expect(exp93.notes).toEqual(["range"]);
  });

  it("bounds the range at UK midnight, across the clocks going back", () => {
    expect(auditRangeBounds({ from: "2026-10-24", to: "2026-10-25" })).toEqual({
      start: new Date("2026-10-23T23:00:00Z"),
      end: new Date("2026-10-26T00:00:00Z"),
    });
  });

  it("spells filters one canonical way and names only the filters used", () => {
    const { filters } = parseAuditFilters({ action: "shop.close", actor: "system" }, NOW);
    expect(canonicalAuditFilters(filters)).toBe(
      "actor=system&action=shop.close&entity=&entityId=&from=2026-11-28&to=2026-12-04",
    );
    expect(auditFilterParams(filters)).toEqual([
      ["actor", "system"],
      ["action", "shop.close"],
      ["from", "2026-11-28"],
      ["to", "2026-12-04"],
    ]);
    expect(auditFilterNames(filters)).toEqual(["actor:system", "action"]);
    const other = parseAuditFilters(
      { action: "shop.close", actor: "system", to: "2026-12-03" },
      NOW,
    );
    expect(canonicalAuditFilters(other.filters)).not.toBe(canonicalAuditFilters(filters));
  });
});

describe("[P2-15] audit log cursor", () => {
  it("round-trips a cursor with microseconds", () => {
    const c = { at: "2026-12-04T11:59:59.123456Z", id: USER };
    expect(decodeAuditCursor(encodeAuditCursor(c))).toEqual(c);
  });

  it("treats a tampered or foreign cursor as the first page", () => {
    const good = encodeAuditCursor({ at: "2026-12-04T11:59:59.123456Z", id: USER });
    for (const bad of [
      undefined,
      "",
      "not base64!",
      `${good}x`,
      Buffer.from('["2026-12-04", "x"]').toString("base64url"),
      Buffer.from('{"at":"2026-12-04T11:59:59.123456Z"}').toString("base64url"),
      Buffer.from(`["2026-13-45T99:99:99.000000Z","${USER}"]`).toString("base64url"),
      "A".repeat(201),
    ]) {
      expect(decodeAuditCursor(bad)).toBeNull();
    }
  });
});

describe("[P2-15] audit meta read-time scrub (design check MEDIUM 2)", () => {
  const scrub = (v: unknown): unknown =>
    JSON.parse(JSON.stringify(v).replace(/07700 ?900123/g, "[redacted]")) as unknown;

  it("masks postcodes, member IDs and names in typed text", () => {
    expect(
      maskFreeText("Complaint from Aisha Khan, member K7Q-42M (k7q42m), SW1A 1AA, see Jo", ["Jo"]),
    ).toBe("Complaint from [name], member [member id] ([member id]), [postcode], see [name]");
    expect(maskFreeText("refund given, shop asked")).toBe("refund given, shop asked");
    expect(maskFreeText("jo.b (x) and JO.B", ["Jo.B (x)"])).toBe("[name] and JO.B");
    expect(maskFreeText("ask jo, then Jo", ["jo"])).toBe("ask [name], then [name]");
  });

  it("masks only the catalogue's free-text keys in the viewer, after the scrub", () => {
    const meta = { from: "active", to: "suspended", reason: "Aisha Khan K7Q-42M 07700 900123" };
    expect(viewerAuditMeta("shop.suspend", meta, scrub, [])).toEqual({
      from: "active",
      to: "suspended",
      reason: "[name] [member id] [redacted]",
    });
    expect(viewerAuditMeta("view_as.end", { reason: "Aisha Khan" }, scrub, [])).toEqual({
      reason: "Aisha Khan",
    });
  });

  it("replaces free text with a placeholder in the export", () => {
    expect(
      exportAuditMeta("shop.close", { reason: "Zoë Brown K7Q-42M", rewardsMoved: 2 }, scrub),
    ).toEqual({ reason: "[free text, 17 chars]", rewardsMoved: 2 });
    expect(freeTextPlaceholder(undefined)).toBe("[free text, 0 chars]");
    expect(exportAuditMeta("shop.close", null, scrub)).toEqual({});
  });
});
