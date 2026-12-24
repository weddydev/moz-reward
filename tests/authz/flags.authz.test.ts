import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { setFeatureFlag } from "@/features/flags/actions";
import { FLAG_STOP } from "@/lib/flag-switches";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs } from "@/server/db/schema";
import { FLAG_KEYS, readFlagStates } from "@/server/services/flags";
import { readPlatformSwitches } from "@/server/services/platform-switches";
import { adminServiceResult, authzMatrix, world } from "./harness";

authzMatrix("setFeatureFlag", {
  allow: ["admin_owner"],
  run: () => setFeatureFlag({ key: "ai_review_help", enabled: false }),
});

// Every key, the switches on /admin/content among them (fu-A-switches): the admin owner alone, never a moderator.
for (const key of FLAG_KEYS) {
  authzMatrix(`setFeatureFlag (${key})`, {
    allow: ["admin_owner"],
    run: () => setFeatureFlag({ key, enabled: FLAG_STOP[key] }),
  });
}

authzMatrix("service readPlatformSwitches (/admin/content)", {
  allow: ["admin_owner", "admin_moderator"],
  run: () => adminServiceResult((scope) => readPlatformSwitches(scope)),
});

it("[P0-07] setFeatureFlag writes an audit entry", async () => {
  const w = await world();
  const base = (await readFlagStates(["game_rewards"]))[0]?.version ?? null;
  const res = await runAsPrincipal(w.principals.admin_owner, () =>
    setFeatureFlag({ key: "game_rewards", enabled: true, base }),
  );
  expect(res).toMatchObject({ ok: true, data: { key: "game_rewards", enabled: true } });
  const rows = await db().select().from(auditLogs).where(eq(auditLogs.entityId, "game_rewards"));
  expect(
    rows.some(
      (r) => r.action === "feature_flag.set" && r.actorId === w.principals.admin_owner?.userId,
    ),
  ).toBe(true);
});

it("[P0-07] setFeatureFlag rejects unknown flags", async () => {
  const w = await world();
  const res = await runAsPrincipal(w.principals.admin_owner, () =>
    setFeatureFlag({ key: "free_money", enabled: true, base: null }),
  );
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe("VALIDATION");
});
