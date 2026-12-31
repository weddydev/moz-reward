import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findBash } from "./lib/find-bash";
import { dockerShim, PG_TAG, parseRestoreArgs, passLine, withHostDocker } from "./restore-host";

const now = new Date("2026-12-23T03:00:00Z");
const base = ["--ssh", "talha@203.0.113.7", "--env", "production", "--key-file", "-"];
const T = mkdtempSync(path.join(tmpdir(), "moz-rh-test-"));
afterAll(() => {
  rmSync(T, { recursive: true, force: true });
});

describe("[P5-12] restore-host arguments", () => {
  it("[P5-12] takes a past point with a zone, or latest", () => {
    expect(parseRestoreArgs([...base, "--target-time", "latest"], now)).toMatchObject({
      host: { dest: "talha@203.0.113.7" },
      env: "production",
      target: "latest",
      infra: "moz-infra",
      diskEncrypted: false,
    });
    expect(parseRestoreArgs([...base, "--target-time", "2026-12-23T02:00:00Z"], now).target).toEqual(new Date("2026-12-23T02:00:00Z")); // prettier-ignore
  });
  it("[P5-12] refuses a missing or future target, a wrong environment and an ssh option in place of a host", () => {
    expect(() => parseRestoreArgs(base, now)).toThrow(/--target-time is required/);
    expect(() => parseRestoreArgs([...base, "--target-time", "2027-01-01T00:00:00Z"], now)).toThrow(/future/); // prettier-ignore
    expect(() => parseRestoreArgs(["--ssh", "-oProxyCommand=x", ...base.slice(2), "--target-time", "latest"], now)).toThrow(/user@host/); // prettier-ignore
    expect(() => parseRestoreArgs([...base, "--env", "test", "--target-time", "latest"], now)).toThrow(/staging or production/); // prettier-ignore
    expect(() => parseRestoreArgs([...base, "--yes"], now)).toThrow(/unknown argument/);
  });
});

describe("[W6 418] the last line of a restore", () => {
  it("names the last commit only when the archive held one", () => {
    const at = "2026-12-23T02:10:00.000Z";
    expect(passLine("staging", 61, { ok: true, checks: [], stoppedAt: at })).toBe(
      `PASS (staging) in 61 s; last commit restored: ${at}. Now deploy.`,
    );
    const none = passLine("staging", 61, { ok: true, checks: [], noCommitSince: at });
    expect(none).toContain(`restore point: the base backup's end, ${at}`);
    expect(none).toContain("see the warning above");
    expect(none).not.toContain("last commit restored");
  });
});

describe("[P5-12] the host's Postgres image", () => {
  it("[P5-12] has the name moz-deploy gives it, whatever the caller's locale", () => {
    const infra = path.resolve(import.meta.dirname, "..", "infra");
    const r = spawnSync(
      findBash(),
      [
        "-c",
        `source "$1/host/moz-deploy"; theirs=$(pg_image "$1"); export LC_ALL=en_US.UTF-8
         cd "$1/postgres"; ${PG_TAG}
         echo "$theirs $tag"`,
        "_",
        infra,
      ],
      { encoding: "utf8" },
    );
    const [theirs, ours] = r.stdout.trim().split(" ");
    expect(theirs).toMatch(/^moz-postgres:[0-9a-f]{16}$/);
    expect(ours).toBe(theirs);
  });
});

describe.skipIf(process.platform === "win32")("[P5-12] the host's docker over SSH", () => {
  // A stand-in ssh: records its own words, then runs the remote command line in a shell where `sudo -n docker`
  // prints each argument it receives on its own line, as the host's would.
  const fakeSsh = `#!/bin/bash
printf '%s\\n' "$*" > "${T}/ssh-args"
remote="\${!#}"
exec "${findBash()}" -c 'sudo() { shift 2; for a in "$@"; do printf "<%s>\\n" "$a"; done; cat; }; '"$remote"
`;
  const run = (args: string[], input: string) => {
    writeFileSync(path.join(T, "ssh"), fakeSsh);
    writeFileSync(path.join(T, "docker"), dockerShim({ dest: "vm", config: "/x y/cfg" }, "/s/cm"));
    chmodSync(path.join(T, "ssh"), 0o700);
    chmodSync(path.join(T, "docker"), 0o700);
    return spawnSync(path.join(T, "docker"), args, {
      input,
      encoding: "utf8",
      env: { ...process.env, PATH: `${T}:${process.env.PATH ?? ""}` },
    });
  };

  it("[P5-12] every argument arrives as it was, spaces, quotes, dollars and newlines included", () => {
    const args = ["exec", "-i", "c", "sh", "-c", ': > "$1" && echo \'it is\' `id`; $(id)', "a\nb", "", "*"]; // prettier-ignore
    expect(run(args, "").stdout).toBe(args.map((a) => `<${a}>\n`).join(""));
    expect(readFileSync(path.join(T, "ssh-args"), "utf8")).toMatch(/^-F \/x y\/cfg -o BatchMode=yes .* vm sudo -n docker /); // prettier-ignore
  });
  it("[P5-12] passes stdin on for -i only", () => {
    expect(run(["exec", "-i", "c"], "body").stdout).toBe("<exec>\n<-i>\n<c>\nbody");
    run(["ps"], "");
    expect(readFileSync(path.join(T, "ssh-args"), "utf8")).toMatch(/^-n /);
  });
  it("[P5-12] puts PATH back and removes the shim, also after a failure", async () => {
    const before = process.env.PATH;
    let shim = "";
    await expect(
      withHostDocker({ dest: "vm" }, () => {
        shim = (process.env.PATH ?? "").split(":")[0] ?? "";
        return Promise.reject(new Error("no"));
      }),
    ).rejects.toThrow("no");
    expect(process.env.PATH).toBe(before);
    expect(spawnSync("test", ["-e", shim]).status).toBe(1);
  });
});
