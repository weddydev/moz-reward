import "server-only";
import {
  type ExportNotice,
  pendingExportNotice,
  type PendingExportNotice,
  pendingRecoveryNotice,
  readyExportNotice,
  type RecoveryNotice,
} from "@/lib/me-notices";
import type { CustomerScope } from "@/server/authz/scope";
import { listUserRecoveries } from "@/server/repos/account-recoveries";
import { listUserDataRequests } from "@/server/repos/data-requests";

/** Rows read per kind: far more than a customer ever has live at once (one open request per kind). */
const READ_LIMIT = 10;

export type MeNotices = {
  recovery: RecoveryNotice | null;
  dataExport: ExportNotice | null;
  /** P5-01: a copy of their data still being made (one open export at a time). */
  exportPending: PendingExportNotice | null;
};

/**
 * The P2-13 notices on the customer's own Me page (plan §4 [8], §5 [10]): a pending move of their login email
 * (with Cancel) and a ready copy of their data (with Download). Their own rows only (RLS `*_own_read`); the web
 * role reads state columns, never an address, a file key or a token hash.
 */
export async function readMeNotices(scope: CustomerScope, now = new Date()): Promise<MeNotices> {
  const [recoveries, requests] = await Promise.all([
    listUserRecoveries(scope, scope.userId, READ_LIMIT),
    listUserDataRequests(scope, scope.userId, READ_LIMIT),
  ]);
  return {
    recovery: pendingRecoveryNotice(recoveries, now),
    dataExport: readyExportNotice(requests, now),
    exportPending: pendingExportNotice(requests),
  };
}
