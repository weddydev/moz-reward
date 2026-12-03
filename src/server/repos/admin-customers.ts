import "server-only";
import { sql } from "drizzle-orm";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { withScope } from "./_base";

/*
 * Admin customer tools (P2-13; plan docs/phases/P2-13-plan.md). Every write goes through a SECURITY DEFINER that
 * re-checks the admin role itself (0063); reads are the admin's own RLS-scoped queries, audited by the service.
 */

export type BlockOutcome = "blocked" | "missing" | "erased" | "admin" | "already";
export type UnblockOutcome = "unblocked" | "missing" | "erased" | "not_blocked";

/** Blocks a customer account and deletes its sessions (definer `admin_block_user`, one transaction). */
export async function blockUser(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; userId: string; reason: string },
): Promise<BlockOutcome> {
  // admin-scope: the definer acts on this one account only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ outcome: BlockOutcome }>(
        sql`SELECT public.admin_block_user(${v.id}::uuid, ${v.userId}::uuid, ${v.reason}) AS outcome`,
      ),
    tx,
  );
  return rows[0]?.outcome ?? "missing";
}

/** Ends a customer account's open block (definer `admin_unblock_user`). */
export async function unblockUser(
  scope: AdminScope,
  tx: Transaction,
  v: { userId: string; reason: string },
): Promise<UnblockOutcome> {
  // admin-scope: the definer acts on this one account only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ outcome: UnblockOutcome }>(
        sql`SELECT public.admin_unblock_user(${v.userId}::uuid, ${v.reason}) AS outcome`,
      ),
    tx,
  );
  return rows[0]?.outcome ?? "missing";
}
