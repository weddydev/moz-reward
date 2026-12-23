/** Which statements a run sent, and under which RLS settings: no database (unit-tested in `statement-log.test.ts`). */
import type { DbRole } from "@/server/db/client";

/** The four settings `applySettings` (src/server/repos/_base.ts) sends first in every scoped transaction. */
export type RlsSettings = readonly [
  scope: string,
  userId: string,
  shopId: string,
  viewSessionId: string,
];

export type SeenStatement = {
  query: string;
  params: unknown[];
  role: DbRole;
  /** The `moz_app` transaction's settings when this statement ran (null: system/auth pools, or none seen). */
  settings: RlsSettings | null;
};

const SETTINGS = /set_config\('app\.scope'/i;
const DATA = /^\s*(select|insert|update|delete|with)\b/i;

/**
 * Gives each `moz_app` data statement the last `app.scope` settings seen before it. That is only right while the run
 * awaits one transaction at a time, so two different settings with no `moz_app` statement between them fail
 * `finish()`: transactions opened together (a `Promise.all`) would be labelled with each other's settings, silently.
 * It throws at the end and not in `observe`, where the code under test could catch it.
 */
export function statementLog(): {
  observe: (query: string, params: readonly unknown[], role: DbRole) => void;
  finish: () => SeenStatement[];
} {
  const seen: SeenStatement[] = [];
  let settings: RlsSettings | null = null;
  let unused = false;
  let mixed: string | null = null;
  return {
    observe(query, params, role) {
      if (SETTINGS.test(query)) {
        const next = params.map(String) as unknown as RlsSettings;
        if (unused && settings && settings.join("|") !== next.join("|"))
          mixed ??= `${settings[0]} then ${next[0]}`;
        settings = next;
        unused = true;
        return;
      }
      if (role === "app") unused = false;
      if (!DATA.test(query) || /set_config\(/i.test(query)) return;
      seen.push({ query, params: [...params], role, settings: role === "app" ? settings : null });
    },
    finish() {
      if (mixed)
        throw new Error(
          `recordStatements: two different app.scope settings (${mixed}) came before one moz_app statement, so the ` +
            "statements can't be matched to their settings: run one transaction at a time",
        );
      return seen;
    },
  };
}
