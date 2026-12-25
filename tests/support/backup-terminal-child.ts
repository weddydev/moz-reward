import { readFileSync } from "node:fs";
import { gpgDecrypt } from "../../scripts/backup-pitr";
import { verifyBackup, type VerifyOptions } from "../../scripts/backup-verify";

/** Run by backup-verify.test.ts (KI-398) inside a simulated terminal, stdin piped: `<verify|unwrap> <json file>`. */
async function main(mode: string | undefined, file: string | undefined): Promise<string> {
  const input = JSON.parse(readFileSync(file ?? "", "utf8")) as {
    verify: VerifyOptions;
    unwrap: { home: string; file: string };
  };
  if (mode === "verify") {
    const result = await verifyBackup(input.verify);
    return result.ok ? "RESTORED" : `FAILED ${result.error ?? ""}`;
  }
  const child = gpgDecrypt(input.unwrap.home, input.unwrap.file);
  child.stdout.resume();
  child.stderr.resume();
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return code === 0 ? "UNWRAPPED" : `FAILED gpg exit ${String(code)}`;
}

main(process.argv[2], process.argv[3]).then(
  (line) => process.stdout.write(`${line}\n`),
  (e: unknown) => {
    process.stderr.write(`${String(e)}\n`);
    process.exitCode = 1;
  },
);
