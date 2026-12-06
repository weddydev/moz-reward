import { describe, expect, it } from "vitest";
import { dbAs } from "@/server/db/client";
import { LOAD_SIZES, removeLoadSeed, runLoadSeed } from "@/server/db/load-seed";
import { countLoadSessions, mintLoadSessions } from "../../scripts/lib/load-sessions";

/**
 * P2-16 step H at the launch tier's full size, through the same pools as the CLI (moz_worker for data, moz_auth
 * and Better Auth for sessions), so the role's statement timeout and the set-based inserts are proven at 50,000
 * members before staging. Opt-in: `pnpm test:scale`.
 */
describe("[P2-16] load seed at full size", () => {
  it(
    "[P2-16] 200 shops, 50,000 members, ≥ 50k ledger rows; twice = same counts; 1,000 customer sessions; remove clears it",
    { timeout: 20 * 60_000 },
    async () => {
      const t0 = Date.now();
      const first = await runLoadSeed(dbAs("system"));
      const seedMs = Date.now() - t0;
      expect(first).toMatchObject({
        shops: LOAD_SIZES.shops,
        customers: LOAD_SIZES.customers,
        memberships: LOAD_SIZES.customers,
        staff: LOAD_SIZES.staff,
      });
      expect(first.ledgerEntries).toBeGreaterThanOrEqual(50_000);
      expect(await runLoadSeed(dbAs("system"))).toEqual(first);

      const t1 = Date.now();
      const tokens = await mintLoadSessions(1_000);
      const mintMs = Date.now() - t1;
      expect(tokens.customers).toHaveLength(1_000);
      expect(await countLoadSessions()).toBe(1_000 + LOAD_SIZES.staff);

      const t2 = Date.now();
      const { left } = await removeLoadSeed(dbAs("system"));
      const removeMs = Date.now() - t2;
      expect(Object.values(left).every((n) => n === 0)).toBe(true);
      expect(await countLoadSessions()).toBe(0);
      console.warn(
        `[P2-16] load seed: seed ${String(seedMs)} ms, 1,020 sessions ${String(mintMs)} ms, remove ${String(removeMs)} ms`,
      );
    },
  );
});
