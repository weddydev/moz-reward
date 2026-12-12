import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { planAllows } from "@/lib/plan-state";
import { INBOX_GROUP } from "@/server/notifications/inbox";
import { notificationContent } from "@/server/notifications/push-payload";
import { NOTIFICATION_TYPES } from "@/server/notifications/types";

const ROOT = path.resolve(__dirname, "../../..");
const importsOf = (file: string): string[] =>
  [...readFileSync(path.join(ROOT, file), "utf8").matchAll(/from\s+"([^"]+)"/g)].map(
    (m) => m[1] ?? "",
  );

describe("[P4-09] broadcasts never go by email (PRODUCT §16, ARCHITECTURE §10)", () => {
  it("[P4-09] the broadcast notification type is transactional with no email channel", () => {
    expect(NOTIFICATION_TYPES.broadcast.email).toBeNull();
    expect(NOTIFICATION_TYPES.broadcast.category).toBe("transactional");
    expect(NOTIFICATION_TYPES.broadcast.teamPush).toBeNull();
    // Inbox: under "All" only (decision 7).
    expect(INBOX_GROUP.broadcast).toBeNull();
  });

  it("[P4-09] static: the broadcast service, repo and actions import nothing from src/server/emails", () => {
    for (const file of [
      "src/server/services/broadcasts.ts",
      "src/server/services/broadcast-send.ts",
      "src/server/repos/broadcasts.ts",
      "src/features/admin/broadcasts/actions.ts",
    ]) {
      const imports = importsOf(file);
      expect(imports.length).toBeGreaterThan(0);
      expect(imports.filter((s) => s.includes("server/emails") || s.includes("/emails/"))).toEqual(
        [],
      );
    }
  });

  it("[P4-09] static: the worker's send module imports no auth code and not the admin side (KI-352: argon2)", () => {
    const imports = importsOf("src/server/services/broadcast-send.ts");
    expect(imports.length).toBeGreaterThan(0);
    expect(
      imports.filter(
        (s) => s.includes("/auth/") || s === "./broadcasts" || s === "@/server/services/broadcasts",
      ),
    ).toEqual([]);
    expect(importsOf("src/server/jobs/handlers.ts")).not.toContain("@/server/services/broadcasts");
  });

  it("[P4-09] the push: the admin's title, the body's first line, the dashboard; control characters stripped", () => {
    const content = notificationContent(
      {
        type: "broadcast",
        payload: {
          broadcastId: "0193b2a4-0000-7000-8000-000000000001",
          title: "Planned\nmaintenance",
          body: "Slow from 10pm.\nApprovals still work.",
        },
      },
      { shopName: null },
      "https://moz.test",
    );
    expect(content).toEqual({
      title: "Planned maintenance",
      body: "Slow from 10pm.",
      path: "/dashboard",
    });
  });

  it("[P4-09] PLAN_MATRIX platform-broadcast: active, expiring and grace reached; the rest not", () => {
    for (const s of ["active", "expiring", "grace"] as const)
      expect(planAllows("platform-broadcast", s)).toBe(true);
    for (const s of ["restricted", "suspended", "closed", "pending"] as const)
      expect(planAllows("platform-broadcast", s)).toBe(false);
  });
});
