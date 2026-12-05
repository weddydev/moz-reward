import "server-only";
import { parseAiCap } from "@/lib/ai-cap";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { findAiCap, upsertAiCap } from "@/server/repos/ai-cap";

const CAP_READ = publicScope("the AI daily cap is global configuration, readable by every request");

/** What AI review help may spend today, in pence. */
export async function aiDailyCapPence(): Promise<number> {
  return parseAiCap(await findAiCap(CAP_READ));
}

/** The admin owner changes the cap; the action's template writes the audit row in the same transaction. */
export async function setAiDailyCap(
  scope: AdminScope,
  pence: number,
  tx: Transaction,
): Promise<{ from: number | null; to: number }> {
  const old = await upsertAiCap(scope, pence, tx);
  return { from: old === undefined ? null : parseAiCap(old), to: pence };
}
