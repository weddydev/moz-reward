import { describe, expect, it } from "vitest";
import {
  ADMIN_REASON,
  adminShopActionProblem,
  CLOSURE_REDEEM_DAYS,
  closureRedeemUntil,
  isArchiveDue,
  pausedMs,
  reasonProblem,
  shiftedExpiry,
} from "./shop-admin";

const at = (iso: string): Date => new Date(iso);
const DAY = 86_400_000;

describe("[P2-12] admin shop transitions", () => {
  it("[P2-12] suspend is allowed from every dated plan state only", () => {
    for (const s of ["active", "expiring", "grace", "restricted"] as const) {
      expect(adminShopActionProblem("suspend", s)).toBeNull();
    }
    expect(adminShopActionProblem("suspend", "suspended")).toMatch(/already suspended/);
    expect(adminShopActionProblem("suspend", "closed")).toMatch(/closed/);
    expect(adminShopActionProblem("suspend", "pending")).toMatch(/not active yet/);
  });

  it("[P2-12] restore is allowed from suspended only (a closed shop is never restored)", () => {
    expect(adminShopActionProblem("restore", "suspended")).toBeNull();
    expect(adminShopActionProblem("restore", "closed")).toMatch(/closed/);
    for (const s of ["active", "expiring", "grace", "restricted"] as const) {
      expect(adminShopActionProblem("restore", s)).toMatch(/isn't suspended/);
    }
    expect(adminShopActionProblem("restore", "pending")).toMatch(/not active yet/);
  });

  it("[P2-12] close is allowed from every live or suspended state, never twice", () => {
    for (const s of ["active", "expiring", "grace", "restricted", "suspended"] as const) {
      expect(adminShopActionProblem("close", s)).toBeNull();
    }
    expect(adminShopActionProblem("close", "closed")).toMatch(/already closed/);
    expect(adminShopActionProblem("close", "pending")).toMatch(/not active yet/);
  });
});

describe("[P2-12] admin reasons", () => {
  it("[P2-12] a reason is trimmed and must be 10–500 characters", () => {
    expect(reasonProblem("  ten chars! ")).toBeNull();
    expect(reasonProblem("short")).toMatch(/at least 10/);
    expect(reasonProblem("          ")).toMatch(/at least 10/);
    expect(reasonProblem("x".repeat(ADMIN_REASON.max))).toBeNull();
    expect(reasonProblem("x".repeat(ADMIN_REASON.max + 1))).toMatch(/500/);
  });
});

describe("[P2-12] reward pause while suspended (C-109)", () => {
  it("[P2-12] the pause is the time between suspend and restore, never negative", () => {
    expect(pausedMs(at("2026-12-01T10:00:00Z"), at("2026-12-11T10:00:00Z"))).toBe(10 * DAY);
    expect(pausedMs(at("2026-12-11T10:00:00Z"), at("2026-12-01T10:00:00Z"))).toBe(0);
  });

  it("[P2-12] a reward still valid when the shop was suspended moves on by the pause", () => {
    const suspendedAt = at("2026-12-01T10:00:00Z");
    const restoredAt = at("2026-12-11T10:00:00Z");
    // Due to expire on day 5 of the suspension: 10 days added, so 5 days left after the restore.
    expect(shiftedExpiry(at("2026-12-06T23:59:59Z"), suspendedAt, restoredAt)).toEqual(
      at("2026-12-16T23:59:59Z"),
    );
    // Far-off expiry: still shifted by the whole pause.
    expect(shiftedExpiry(at("2027-03-01T00:00:00Z"), suspendedAt, restoredAt)).toEqual(
      at("2027-03-11T00:00:00Z"),
    );
  });

  it("[P2-12] a reward that had already expired before the suspension is left alone", () => {
    const expired = at("2026-11-30T23:59:59Z");
    expect(shiftedExpiry(expired, at("2026-12-01T10:00:00Z"), at("2026-12-11T10:00:00Z"))).toBe(
      null,
    );
    // Exactly at the suspension instant counts as expired (expires_at > suspended_at is required).
    const edge = at("2026-12-01T10:00:00Z");
    expect(shiftedExpiry(edge, edge, at("2026-12-11T10:00:00Z"))).toBeNull();
  });

  it("[P2-12] two suspensions with a restore between add each pause once", () => {
    let expiry = at("2026-12-20T00:00:00Z");
    expiry =
      shiftedExpiry(expiry, at("2026-12-01T00:00:00Z"), at("2026-12-04T00:00:00Z")) ?? expiry;
    expiry =
      shiftedExpiry(expiry, at("2026-12-10T00:00:00Z"), at("2026-12-15T00:00:00Z")) ?? expiry;
    expect(expiry).toEqual(at("2026-12-28T00:00:00Z"));
  });
});

describe("[P2-12] closure timeline", () => {
  const closedAt = at("2026-12-03T10:00:00Z");

  it("[P2-12] rewards redeem for 30 days after the closure", () => {
    expect(CLOSURE_REDEEM_DAYS).toBe(30);
    expect(closureRedeemUntil(closedAt)).toEqual(at("2027-01-02T10:00:00Z"));
  });

  it("[P2-12] the archive is due only once the 30 days have passed", () => {
    expect(isArchiveDue(closedAt, at("2027-01-02T09:59:59Z"))).toBe(false);
    expect(isArchiveDue(closedAt, at("2027-01-02T10:00:00Z"))).toBe(true);
    expect(isArchiveDue(null, at("2027-06-01T00:00:00Z"))).toBe(false);
  });
});
