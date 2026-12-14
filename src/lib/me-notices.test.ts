import { describe, expect, it } from "vitest";
import { DSAR_LINK_MAX_DOWNLOADS } from "@/server/db/schema/customer-admin";
import {
  DSAR_MAX_DOWNLOADS,
  type ExportRow,
  pendingExportNotice,
  pendingRecoveryNotice,
  type RecoveryRow,
  readyExportNotice,
} from "./me-notices";

const NOW = new Date("2026-12-04T12:00:00Z");
const H = 3_600_000;
const DAY = 24 * H;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);

const recovery = (over: Partial<RecoveryRow> = {}): RecoveryRow => ({
  id: "r1",
  status: "approved",
  holdUntil: at(48 * H),
  newEmailMasked: "n***@example.com",
  ...over,
});

const exportRow = (over: Partial<ExportRow> = {}): ExportRow => ({
  id: "e1",
  kind: "export",
  status: "ready",
  requestedAt: at(-DAY - H),
  finishedAt: at(-DAY),
  sweptAt: null,
  downloadCount: 0,
  ...over,
});

describe("[P2-13] Me's recovery notice", () => {
  it("shows an approved move while its hold runs, with the masked address and when it changes", () => {
    expect(pendingRecoveryNotice([recovery()], NOW)).toEqual({
      recoveryId: "r1",
      changesAt: at(48 * H),
      newEmailMasked: "n***@example.com",
    });
  });

  it.each([
    ["open (not approved yet)", recovery({ status: "open", holdUntil: null })],
    ["cancelled", recovery({ status: "cancelled" })],
    ["completed", recovery({ status: "completed" })],
    ["failed", recovery({ status: "failed" })],
    ["past its hold (the job finishes it)", recovery({ holdUntil: at(-1) })],
    ["exactly at its hold's end", recovery({ holdUntil: NOW })],
  ])("hides one that is %s", (_name, row) => {
    expect(pendingRecoveryNotice([row], NOW)).toBeNull();
  });

  it("picks the live one among finished ones", () => {
    const rows = [recovery({ id: "old", status: "cancelled" }), recovery({ id: "live" })];
    expect(pendingRecoveryNotice(rows, NOW)?.recoveryId).toBe("live");
  });
});

describe("[P2-13] Me's export-ready notice", () => {
  it("allows as many downloads as the table does", () => {
    expect(DSAR_MAX_DOWNLOADS).toBe(DSAR_LINK_MAX_DOWNLOADS);
  });

  it("shows a ready export until 7 days after it was ready, with the downloads left", () => {
    expect(readyExportNotice([exportRow({ downloadCount: 2 })], NOW)).toEqual({
      requestId: "e1",
      availableUntil: at(6 * DAY),
      downloadsLeft: 3,
    });
    // One millisecond before the end it still shows; at the end it is gone.
    expect(readyExportNotice([exportRow({ finishedAt: at(-7 * DAY + 1) })], NOW)).not.toBeNull();
    expect(readyExportNotice([exportRow({ finishedAt: at(-7 * DAY) })], NOW)).toBeNull();
  });

  it.each([
    ["a deletion request", exportRow({ kind: "deletion" })],
    ["still being made", exportRow({ status: "pending", finishedAt: null })],
    ["failed", exportRow({ status: "failed" })],
    ["cancelled", exportRow({ status: "cancelled" })],
    ["swept (file gone)", exportRow({ sweptAt: at(-H) })],
    ["downloaded 5 times", exportRow({ downloadCount: 5 })],
  ])("hides %s", (_name, row) => {
    expect(readyExportNotice([row], NOW)).toBeNull();
  });

  it("picks the newest usable export", () => {
    const rows = [
      exportRow({ id: "older", finishedAt: at(-3 * DAY) }),
      exportRow({ id: "newer", finishedAt: at(-H) }),
      exportRow({ id: "used", finishedAt: at(-1), downloadCount: 5 }),
    ];
    expect(readyExportNotice(rows, NOW)?.requestId).toBe("newer");
  });
});

describe("[P5-01] Me's export-in-progress notice (plan §3)", () => {
  it("shows a pending export with the day it was asked for", () => {
    const row = exportRow({ status: "pending", finishedAt: null, requestedAt: at(-2 * H) });
    expect(pendingExportNotice([row])).toEqual({ requestId: "e1", requestedAt: at(-2 * H) });
  });

  it.each([
    ["a ready export", exportRow()],
    ["a pending deletion", exportRow({ kind: "deletion", status: "pending", finishedAt: null })],
    ["a failed export", exportRow({ status: "failed", finishedAt: null })],
    ["a cancelled export", exportRow({ status: "cancelled", finishedAt: null })],
  ])("hides %s", (_name, row) => {
    expect(pendingExportNotice([row])).toBeNull();
  });
});
