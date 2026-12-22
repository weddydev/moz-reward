/**
 * TEMPORARY (T-34, removed after P6-01). The one-off move of the UK demo shops from staging to production
 * (docs/plans/fu-B-p601tool.md §9). Run only by the host script, in a one-off worker container; the usage and exit codes
 * are in `lib/shop-move-main.ts` and `lib/shop-move-cli.ts`.
 *
 *   node cli/shop-move.mjs export --shops <code,…> [--exclude-user <id>]… [--commit --list <new file>]
 *     key (32 bytes) on stdin and archive on stdout with --commit; without it, counts only
 *   node cli/shop-move.mjs import --launch-at <time> [--commit --expect <digest>]
 *     key, then archive, on stdin; needs the role moz_shop_import; without --commit everything is rolled back
 *   node cli/shop-move.mjs clean-files --shops <id,…> [--commit]
 *     photo files of an import that didn't happen; only shops with no row on production
 *   node cli/shop-move.mjs reconcile                                  the list on stdin; read-only
 *   node cli/shop-move.mjs close-sign-in --admin <id> [--commit --operator <login>]   the list on stdin
 */
import "./load-env";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { onlyPhotoLoaders } from "@/server/shop-move/photos";
import { shopMoveMain } from "./lib/shop-move-main";

shopMoveMain(
  process.argv.slice(2),
  {
    appEnv: process.env.APP_ENV,
    release: process.env.APP_RELEASE || undefined,
    maintenance: process.env.MAINTENANCE,
  },
  {
    line: (text) => {
      console.warn(text);
    },
    stdin: process.stdin,
    stdout: (chunk) =>
      new Promise((resolve, reject) => {
        process.stdout.write(chunk, (err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  },
  async () => {
    setDbProcess("worker");
    onlyPhotoLoaders();
    await bootOrExit(runBootChecks);
  },
).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`shop-move: failed: ${err instanceof Error ? err.name : "error"}`);
    process.exit(1);
  },
);
