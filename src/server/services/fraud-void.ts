import "server-only";
import type { Transaction } from "@/server/db/client";

/**
 * C-307 / H3 (human, 11 Dec 2026: no claw-back; plan docs/plans/p4-08.md §4): what a voided game session's paid bonus
 * gets. Nothing today: the bonus stays; the session is off the board and the best recomputed by `game_session_void`.
 * This is the one place a claw-back would be added, called from the void job only (static test in
 * tests/integration/fraud-monitor.test.ts). Its own module, not fraud-monitor.ts: the worker must not reach the
 * step-up (auth) chain that service imports (KI-352).
 */
export async function voidSessionBonus(
  _tx: Transaction,
  _session: { id: string; userId: string },
): Promise<void> {
  // No claw-back by decision (H3).
}
