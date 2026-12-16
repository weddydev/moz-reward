import { describe, expect, it, vi } from "vitest";
import { withOwnerInheritance } from "./migrate";
import type postgres from "postgres";

/**
 * P5-07 step B finding (plan docs/plans/p5-07.md §10): the release owner inherits the definer-owner roles only while
 * migrations run. The real roles are proven by `pnpm db:release-check` (steps 8–10, a throwaway Postgres); these
 * check the window's order and its `finally` on a stand-in client.
 */
function fakeClient(opts: { superuser: boolean; admin: string[]; inheriting: string[] }): {
  client: postgres.Sql;
  unsafe: string[];
} {
  const unsafe: string[] = [];
  const tag = (strings: TemplateStringsArray): Promise<unknown[]> => {
    const text = strings.join("?");
    if (text.includes("rolsuper")) return Promise.resolve([{ superuser: opts.superuser }]);
    if (text.includes("admin_option")) return Promise.resolve(opts.admin.map((role) => ({ role })));
    if (text.includes("inherit_option"))
      return Promise.resolve(opts.inheriting.map((role) => ({ role })));
    return Promise.reject(new Error(`unexpected query: ${text}`));
  };
  const client = Object.assign(tag, {
    unsafe: (q: string) => {
      unsafe.push(q);
      return Promise.resolve([]);
    },
  });
  return { client: client as unknown as postgres.Sql, unsafe };
}

describe("[P5-07] migrate.ts owner inheritance window (step B finding)", () => {
  it("changes nothing for a superuser (local, CI)", async () => {
    const { client, unsafe } = fakeClient({ superuser: true, admin: ["moz_rls"], inheriting: [] });
    const run = vi.fn(() => Promise.resolve("done"));
    await expect(withOwnerInheritance(client, run)).resolves.toBe("done");
    expect(run).toHaveBeenCalledOnce();
    expect(unsafe).toEqual([]);
  });

  it("inherits every administered role during the run, then sets every inheriting one back, the migrations' own too", async () => {
    const { client, unsafe } = fakeClient({
      superuser: false,
      admin: ["moz_invite", "moz_rls"],
      inheriting: ["moz_invite", "moz_new_definer", "moz_rls"],
    });
    let during: string[] = [];
    await withOwnerInheritance(client, () => {
      during = [...unsafe];
      return Promise.resolve();
    });
    expect(during).toEqual([
      "GRANT moz_invite TO CURRENT_USER WITH INHERIT TRUE",
      "GRANT moz_rls TO CURRENT_USER WITH INHERIT TRUE",
    ]);
    expect(unsafe.slice(2)).toEqual([
      "GRANT moz_invite TO CURRENT_USER WITH INHERIT FALSE",
      "GRANT moz_new_definer TO CURRENT_USER WITH INHERIT FALSE",
      "GRANT moz_rls TO CURRENT_USER WITH INHERIT FALSE",
    ]);
  });

  it("sets inheritance back after a failed migration and rethrows its error", async () => {
    const { client, unsafe } = fakeClient({
      superuser: false,
      admin: ["moz_rls"],
      inheriting: ["moz_rls"],
    });
    const failure = new Error("migration 0142 failed");
    await expect(withOwnerInheritance(client, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(unsafe.at(-1)).toBe("GRANT moz_rls TO CURRENT_USER WITH INHERIT FALSE");
  });

  it("refuses a role name it would have to quote (never interpolated into SQL)", async () => {
    const { client, unsafe } = fakeClient({
      superuser: false,
      admin: ['"Odd; DROP"'],
      inheriting: [],
    });
    const run = vi.fn(() => Promise.resolve());
    await expect(withOwnerInheritance(client, run)).rejects.toThrow(/unexpected role name/);
    expect(run).not.toHaveBeenCalled();
    expect(unsafe).toEqual([]);
  });
});
