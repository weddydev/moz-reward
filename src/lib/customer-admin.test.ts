import { describe, expect, it } from "vitest";
import {
  RECOVERY_HOLD_MS,
  customerSearchKind,
  dataRequestDueAt,
  maskEmail,
  recoveryProblem,
  type RecoveryView,
} from "./customer-admin";

describe("[P2-13] customerSearchKind", () => {
  it("reads an email by its @, lower-cased and trimmed", () => {
    expect(customerSearchKind("  Sam.Smith@Example.COM ")).toEqual({
      kind: "email",
      email: "sam.smith@example.com",
    });
  });

  it("reads digits with + or a leading 0 as a phone number", () => {
    expect(customerSearchKind("07400 123456")).toEqual({ kind: "phone", phone: "07400 123456" });
    expect(customerSearchKind("+44 7400 123 456")).toEqual({
      kind: "phone",
      phone: "+44 7400 123 456",
    });
  });

  it("reads a 6-character code as a member ID, still searching names that spell one", () => {
    expect(customerSearchKind("k7m-2pq")).toEqual({
      kind: "member",
      memberId: "K7M2PQ",
      name: null,
    });
    expect(customerSearchKind("Shabaz")).toEqual({
      kind: "member",
      memberId: "SHABAZ",
      name: "Shabaz",
    });
  });

  it("reads anything else of 2–80 characters as a name", () => {
    expect(customerSearchKind("  Jo ")).toEqual({ kind: "name", name: "Jo" });
    expect(customerSearchKind("Mary-Anne O'Neill")).toEqual({
      kind: "name",
      name: "Mary-Anne O'Neill",
    });
  });

  it("refuses empty, one-character, over-long and malformed input", () => {
    expect(customerSearchKind("")).toEqual({ kind: "invalid" });
    expect(customerSearchKind(" a ")).toEqual({ kind: "invalid" });
    expect(customerSearchKind("x".repeat(81))).toEqual({ kind: "invalid" });
    expect(customerSearchKind("@")).toEqual({ kind: "invalid" });
    expect(customerSearchKind(`${"a".repeat(250)}@b.co`)).toEqual({ kind: "invalid" });
  });
});

describe("[P2-13] dataRequestDueAt", () => {
  it("is one calendar month later at the same time", () => {
    expect(dataRequestDueAt(new Date("2026-12-03T10:15:00Z")).toISOString()).toBe(
      "2027-01-03T10:15:00.000Z",
    );
  });

  it("clamps to the last day of a shorter month", () => {
    expect(dataRequestDueAt(new Date("2027-01-31T09:00:00Z")).toISOString()).toBe(
      "2027-02-28T09:00:00.000Z",
    );
    expect(dataRequestDueAt(new Date("2028-01-31T09:00:00Z")).toISOString()).toBe(
      "2028-02-29T09:00:00.000Z",
    );
    expect(dataRequestDueAt(new Date("2026-03-31T23:30:00Z")).toISOString()).toBe(
      "2026-04-30T23:30:00.000Z",
    );
  });
});

describe("[P2-13] recoveryProblem", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const open: RecoveryView = { status: "open", openedBy: "a1", holdUntil: null };
  const approved: RecoveryView = {
    status: "approved",
    openedBy: "a1",
    holdUntil: new Date(now.getTime() + 1000),
  };

  it("lets a different admin approve an open request", () => {
    expect(recoveryProblem("approve", open, "a2", now)).toBeNull();
  });

  it("refuses the opener approving their own request", () => {
    expect(recoveryProblem("approve", open, "a1", now)).toMatch(/different admin/);
  });

  it("approves only open requests", () => {
    expect(recoveryProblem("approve", approved, "a2", now)).toMatch(/already approved/);
    expect(recoveryProblem("approve", { ...open, status: "cancelled" }, "a2", now)).toMatch(
      /cancelled/,
    );
  });

  it("cancels open or approved requests, nothing finished", () => {
    expect(recoveryProblem("cancel", open, "a1", now)).toBeNull();
    expect(recoveryProblem("cancel", approved, "a3", now)).toBeNull();
    expect(recoveryProblem("cancel", { ...approved, status: "completed" }, "a3", now)).toMatch(
      /already finished/,
    );
    expect(recoveryProblem("cancel", { ...approved, status: "failed" }, "a3", now)).toMatch(
      /already finished/,
    );
  });

  it("completes only after the 72 h hold", () => {
    expect(RECOVERY_HOLD_MS).toBe(72 * 3_600_000);
    expect(recoveryProblem("complete", approved, null, now)).toMatch(/hold/);
    expect(
      recoveryProblem("complete", { ...approved, holdUntil: new Date(now.getTime()) }, null, now),
    ).toBeNull();
    expect(recoveryProblem("complete", open, null, now)).toMatch(/not approved/);
  });
});

describe("[P2-13] maskEmail", () => {
  it("keeps the first character and the domain only", () => {
    expect(maskEmail("aisha.khan@example.com")).toBe("a***@example.com");
    expect(maskEmail("a@b.co")).toBe("a***@b.co");
  });

  it("never echoes something that isn't an address", () => {
    expect(maskEmail("no-at-sign")).toBe("***");
    expect(maskEmail("@example.com")).toBe("***");
  });
});
