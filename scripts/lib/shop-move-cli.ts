import { parseArgs } from "node:util";
import { z } from "zod";
import { normaliseShopCode } from "@/lib/codes";

/** TEMPORARY (T-34). The `shop-move` CLI's arguments and environment rule (fu-B-p601tool step C; plan §9). */
export const SHOP_MOVE_USAGE = `usage (key, archive or list on stdin, never as an argument):
  shop-move export --shops <code,…> [--exclude-user <id>]… [--commit --list <new file>]
  shop-move reconcile
  shop-move close-sign-in --admin <id> [--commit]`;

export type ShopMoveArgs =
  | {
      command: "export";
      shops: string[];
      exclude: string[];
      commit: boolean;
      /** Where the list for `reconcile` goes; only with `commit`. */
      list: string | null;
    }
  | { command: "reconcile" }
  | { command: "close-sign-in"; admin: string; commit: boolean };

const uuid = z.uuid().max(36);
const MAX_SHOPS = 100;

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
  if (command === "reconcile" && only()) return { command };
  if (command === "close-sign-in" && only("admin", "commit")) {
    if (!uuid.safeParse(values.admin).success) return bad("--admin: the acting admin's user id");
    return { command, admin: values.admin ?? "", commit };
  }
  return bad("not a command, or an option that isn't its own");
}

/** These commands read or change the copy that is left behind: an allow-list, so production and a typo are refused. */
export function shopMoveRefusal(appEnv: string | undefined): string | null {
  return appEnv === "staging" || appEnv === "local" || appEnv === "test"
    ? null
    : "refused: only on staging (APP_ENV)";
}
