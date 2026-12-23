import { parseArgs } from "node:util";
import { z } from "zod";
import { normaliseShopCode } from "@/lib/codes";

/** TEMPORARY (T-34). The `shop-move` CLI's arguments and environment rule (fu-B-p601tool step C; plan §9). */
export const SHOP_MOVE_USAGE = `usage (key, archive or list on stdin, never as an argument):
  shop-move export --shops <code,…> [--exclude-user <id>]… [--commit --list <new file>]
  shop-move import --launch-at <time with its zone> [--commit --expect <the dry run's digest>]
  shop-move clean-files --shops <id,…> [--commit]
  shop-move reconcile [--sign-ins]
  shop-move close-sign-in --admin <id> [--commit --operator <login> [--accept <id,…>]]`;

export type ShopMoveArgs =
  | {
      command: "export";
      shops: string[];
      exclude: string[];
      commit: boolean;
      /** Where the list for `reconcile` goes; only with `commit`. */
      list: string | null;
    }
  | {
      command: "import";
      launchAt: Date;
      /** The dry run's digest; null: a dry run. */
      expect: string | null;
    }
  | {
      command: "clean-files";
      /** Shop ids, not codes: these shops have no row to look a code up in. */
      shops: string[];
      commit: boolean;
    }
  | {
      command: "reconcile";
      /** Also counts who can still sign in on staging. */
      signIns: boolean;
    }
  | {
      command: "close-sign-in";
      admin: string;
      commit: boolean;
      /** Who runs it on the host (their login there), for the audit row; only with `commit`. */
      operator: string | null;
      /** Accounts that stay open on a human's yes; only with `commit`. */
      accept: string[];
    };

const uuid = z.uuid().max(36);
const launchTime = z.iso.datetime({ offset: true }).max(40);
const digest = z
  .string()
  .max(64)
  .regex(/^[0-9a-f]{64}$/);
const login = z
  .string()
  .max(32)
  .regex(/^[a-z_][a-z0-9_-]*$/);
const MAX_SHOPS = 100;
/** Each one is a person's decision, and is named in the audit row. */
const MAX_ACCEPT = 100;

/** What was typed is never repeated in the error: it could be a name or an address. */
export function shopMoveArgs(argv: readonly string[]): ShopMoveArgs | { error: string } {
  const bad = (why: string) => ({ error: `${why}\n${SHOP_MOVE_USAGE}` });
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        shops: { type: "string" },
        "exclude-user": { type: "string", multiple: true },
        list: { type: "string" },
        admin: { type: "string" },
        accept: { type: "string" },
        "launch-at": { type: "string" },
        expect: { type: "string" },
        operator: { type: "string" },
        "sign-ins": { type: "boolean" },
        commit: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch {
    return bad("an option that isn't known, or without its value");
  }
  const { values, positionals } = parsed;
  const [command, ...extra] = positionals;
  if (extra.length > 0) return bad("one command at a time");
  const commit = values.commit === true;
  const only = (...allowed: string[]) => Object.keys(values).every((k) => allowed.includes(k));

  if (command === "export" && only("shops", "exclude-user", "list", "commit")) {
    const shops = (values.shops ?? "").split(",").map((code) => normaliseShopCode(code));
    const known = shops.filter((code) => code !== null);
    if (known.length !== shops.length) return bad("--shops: a list of shop codes");
    if (new Set(known).size !== known.length) return bad("--shops: a shop is named twice");
    if (known.length > MAX_SHOPS) return bad(`--shops: at most ${String(MAX_SHOPS)}`);
    const exclude = values["exclude-user"] ?? [];
    if (!exclude.every((id) => uuid.safeParse(id).success)) return bad("--exclude-user: a user id");
    const list = values.list ?? null;
    if (commit !== Boolean(list)) return bad("--commit and --list go together");
    return { command, shops: known, exclude: exclude.map((e) => e.toLowerCase()), commit, list };
  }
  if (command === "import" && only("launch-at", "expect", "commit")) {
    const at = launchTime.safeParse(values["launch-at"]);
    if (!at.success) return bad("--launch-at: a time with its zone, like 2027-01-05T09:00:00Z");
    if (commit !== (values.expect !== undefined)) return bad("--commit and --expect go together");
    if (commit && !digest.safeParse(values.expect).success)
      return bad("--expect: the digest the dry run printed");
    return { command, launchAt: new Date(at.data), expect: values.expect ?? null };
  }
  if (command === "clean-files" && only("shops", "commit")) {
    const shops = (values.shops ?? "").split(",").map((id) => id.toLowerCase());
    if (!shops.every((id) => uuid.safeParse(id).success)) return bad("--shops: a list of shop ids");
    if (shops.length > MAX_SHOPS) return bad(`--shops: at most ${String(MAX_SHOPS)}`);
    return { command, shops: [...new Set(shops)], commit };
  }
  if (command === "reconcile" && only("sign-ins"))
    return { command, signIns: values["sign-ins"] === true };
  if (command === "close-sign-in" && only("admin", "commit", "operator", "accept")) {
    if (!uuid.safeParse(values.admin).success) return bad("--admin: the acting admin's user id");
    const { operator } = values;
    if (commit !== (operator !== undefined)) return bad("--commit and --operator go together");
    if (commit && !login.safeParse(operator).success)
      return bad("--operator: the login of who runs it");
    const accept = (values.accept?.split(",") ?? []).map((id) => id.toLowerCase());
    if (!accept.every((id) => uuid.safeParse(id).success))
      return bad("--accept: a list of user ids");
    if (accept.length > 0 && !commit) return bad("--accept only goes with --commit");
    if (accept.length > MAX_ACCEPT) return bad(`--accept: at most ${String(MAX_ACCEPT)}`);
    return {
      command,
      admin: values.admin ?? "",
      commit,
      operator: operator ?? null,
      accept: [...new Set(accept)],
    };
  }
  return bad("not a command, or an option that isn't its own");
}

/**
 * Where a command may run: an allow-list, so an unset APP_ENV and a typo are refused. `import` and `clean-files` write
 * production and never staging; the others read or close the copy that is left behind, so never production. The real import also
 * needs production in maintenance: the host script passes Caddy's own setting along (plan §8).
 */
export function shopMoveRefusal(
  what: { command: ShopMoveArgs["command"]; commit: boolean },
  env: { appEnv: string | undefined; maintenance?: string | undefined },
): string | null {
  const { appEnv } = env;
  if (appEnv === "local" || appEnv === "test") return null;
  const { command } = what;
  if (command !== "import" && command !== "clean-files")
    return appEnv === "staging" ? null : "refused: only on staging (APP_ENV)";
  if (appEnv !== "production") return `refused: ${command} runs only on production (APP_ENV)`;
  return command === "import" && what.commit && env.maintenance !== "on"
    ? "refused: production isn't in maintenance (MAINTENANCE)"
    : null;
}
