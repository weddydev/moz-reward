import { describe, expect, it } from "vitest";
import { PURGE_RULE_KEYS, type PurgeRuleKey } from "@/lib/retention";
import type { RetentionResult } from "@/server/services/retention-job";
import { SWEEPS } from "./sweeps";

describe("[P2-13] the retention sweep's audit row", () => {
  it("counts every kind of deletion or flag the run reports, so a run that only drops audit months is on record (review LOW 2)", () => {
    // Every count of RetentionResult but the budget marker: the type check fails when the result gains a key.
    const others: Record<Exclude<keyof RetentionResult, PurgeRuleKey | "budgetHit">, true> = {
      notificationMonths: true,
      auditMonths: true,
      auditMonthsRefused: true,
      inactiveFlagged: true,
      inactiveCleared: true,
      listingPhotoFiles: true,
    };
    expect([...SWEEPS.retention.audit.changes].sort()).toEqual(
      [...PURGE_RULE_KEYS, ...Object.keys(others)].sort(),
    );
  });
});
