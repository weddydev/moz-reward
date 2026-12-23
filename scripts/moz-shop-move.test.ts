import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findBash } from "./lib/find-bash";

// Each test starts the script several times: seconds under load, over the default 5 s (KI-229).
vi.setConfig({ testTimeout: 60_000 });

/**
 * fu-B-p601tool step E: `infra/host/moz-shop-move` runs for real against stubs, as moz-deploy-release.test.ts does it.
 * Docker, Compose, Postgres, the backup and the ramfs mount are shell functions that keep their state in files and
 * write each call to a log, so the tests read what was done, in which order, and what a cut-off run left.
 */
const script = path.resolve(import.meta.dirname, "..", "infra", "host", "moz-shop-move");
const bash = findBash();
const SHA = "a".repeat(40);
const USER = "01900000-0000-7000-8000-000000000001";
const OTHER = "01900000-0000-7000-8000-000000000002";
const SHOPS = ["01900000-0000-7000-8000-0000000000a1", "01900000-0000-7000-8000-0000000000a2"];
const EARLIER = "01900000-0000-7000-8000-0000000000b1";
const listOf = (shops: string[]): string =>
  `${JSON.stringify({ format: 2, shops, people: [], excluded: [] })}\n${"0".repeat(64)}`;
const LAUNCH = "2027-01-05T09:00:00Z";
const DIGEST = "0a".repeat(32);

// FAIL tokens: export, import, reconcile, backup, create, drop, worker (it won't start), docker (every read fails), hang (the import never ends),
// deploy-once / deploy-always (a release lands while the backup runs).
const STUBS = String.raw`
T=$MOZ_T
has_fail() { [[ " $FAIL " == *" $1 "* ]]; }
note() { echo "$*" >>"$T/calls"; }
STATE_DIR=$T/state; RECORD_DIR=$T/record; KEY_DIR=$T/key; MOVE_LOCK=$T/move.lock; DEPLOY_LOCK=$T/deploy.lock; CORE_PATTERN=$T/core
LOCK_WAIT=2
data_dir() { echo "$T/data/$1"; }
etc_dir() { echo "$T/etc/$1"; }
release_dir() { echo "$T/releases/$1/$2"; }
is_terminal() { [[ ! -e $T/no-terminal ]]; }
make_dir() { mkdir -p -m "$1" "$3"; }
keep_list() { cat "$1" >"$2"; }
root_only() { note "root only"; }
mount_key_dir() { note mount; mkdir -p "$KEY_DIR"; : >"$T/ramfs"; }
unmount_key_dir() { note unmount; rm -rf "$KEY_DIR" "$T/ramfs"; }
key_dir_is_ramfs() { [[ -e $T/ramfs ]]; }
run_backup() {
  note "backup role=$(cat "$T/role") worker=$(cat "$T/worker") lock=$(flock -n "$T/deploy.lock" true && echo free || echo held)"
  if has_fail deploy-always || { has_fail deploy-once && [[ ! -e $T/deployed ]]; }; then
    : >"$T/deployed"; echo release >>"$T/data/production/release-history"; echo running >"$T/worker"
  fi
  ! has_fail backup
}
docker() {
  ! has_fail docker || return 1
  local all="$*"
  case "$1" in
    ps)
      case $all in
        *service=worker*) [[ $(cat "$T/worker") != running ]] || echo worker-id ;;
        *service=caddy*) echo caddy-id ;;
        *name=*) if [[ $all == *production-shop-move* && -e $T/container ]]; then echo one-off; fi ;;
      esac ;;
    inspect) cat "$T/caddy-env" ;;
    image) echo "APP_ENV=$(cat "$T/image-env" 2>/dev/null || { [[ $all == *staging* ]] && echo staging || echo production; })" ;;
    rm) note "docker rm role=$(cat "$T/role")"; kill "$(cat "$T/container")" 2>/dev/null; rm -f "$T/container" ;;
  esac
}
psql_super() {
  ! has_fail docker || return 1
  case "$*" in
    *pg_roles*) cat "$T/role" ;;
    *audit_logs*)
      ! has_fail audit || return 1
      # The file holds the shops production has an import row of, one id a line; asked for some of them, or for any.
      local id n=0
      while read -r id; do
        [[ -n $id ]] || continue
        if [[ $* != *"entity_id::text IN"* || $* == *"$id"* ]]; then n=$((n + 1)); fi
      done <"$T/imported"
      echo "$n" ;;
    *)
      local sql; sql=$(cat)
      if [[ $sql == *"CREATE ROLE"* ]]; then
        note "role create lock=$(flock -n "$T/deploy.lock" true && echo free || echo held)"; echo 1 >"$T/role"; ! has_fail create
      else
        note "role drop"; ! has_fail drop || return 1; echo 0 >"$T/role"
      fi ;;
  esac
}
compose() {
  local env=$1; shift 2
  case "$*" in
    *"stop worker"*) note "$env stop worker"; echo exited >"$T/worker" ;;
    *" worker" ) note "$env start worker"; ! has_fail worker || return 1; echo running >"$T/worker" ;;
    *shop-move.mjs*)
      local in; in=$(cat | wc -c)
      note "$env run stdin=$((in)) :: $*"
      echo "$BASHPID" >"$T/container"
      case "$*" in
        *" export "*)
          printf 'sealed archive'
          if [[ $* == *--commit* ]]; then cp -P "$T/exported-list" "$STATE_DIR/out/list"; fi
          rm -f "$T/container"; ! has_fail export ;;
        *" import "*)
          note "import role=$(cat "$T/role") worker=$(cat "$T/worker")"
          if has_fail hang; then : >"$T/hanging"; exec sleep 30; fi
          rm -f "$T/container"
          ! has_fail import || return 1
          if [[ $* == *--commit* ]]; then cat "$T/moved-shops" >>"$T/imported"; fi ;;
        *" reconcile"*)
          rm -f "$T/container"
          if [[ $* == *--sign-ins* ]]; then cat "$T/sign-ins" >&2; fi
          cat "$T/reconcile" >&2; ! has_fail reconcile ;;
        *) rm -f "$T/container" ;;
      esac ;;
  esac
}
`;

let t = "";
const at = (...p: string[]): string => path.join(t, ...p);
const read = (...p: string[]): string => readFileSync(at(...p), "utf8").trim();
const state = (values: Record<string, string>): void => {
  for (const [name, value] of Object.entries(values)) writeFileSync(at(name), `${value}\n`);
};
beforeEach(() => {
  t = mkdtempSync(path.join(tmpdir(), "moz-shop-move-"));
  for (const env of ["staging", "production"]) {
    mkdirSync(at("data", env), { recursive: true });
    mkdirSync(at("etc", env, "env"), { recursive: true });
    mkdirSync(at("releases", env, SHA, "infra", "postgres"), { recursive: true });
    writeFileSync(at("data", env, "release-current"), `${SHA}\n`);
    writeFileSync(at("data", env, "release-history"), "first\n");
    for (const f of ["shop-import-role.sql", "shop-import-role-drop.sql"])
      writeFileSync(
        at("releases", env, SHA, "infra", "postgres", f),
        readFileSync(path.resolve(import.meta.dirname, "..", "infra", "postgres", f)),
      );
  }
  writeFileSync(at("etc", "production", "env", "caddy.env"), "APP_HOST='x'\nMAINTENANCE='on'\n");
  state({
    calls: "",
    role: "0",
    imported: "",
    "moved-shops": SHOPS.join("\n"),
    "exported-list": listOf(SHOPS),
    worker: "running",
    core: "core",
    "caddy-env": "APP_HOST=x\nMAINTENANCE=on",
    reconcile: "reconcile: 0 of 2 people changed",
    "sign-ins": "sign-ins: 1 of 2 still open on staging",
  });
  writeFileSync(at("calls"), "");
});
afterEach(() => {
  rmSync(t, { recursive: true, force: true });
});

type Ran = { status: number | null; stdout: string; stderr: string; calls: string[] };
const program = `source "$1"; shift; ${STUBS}\nguarded "$@"`;
const YES = "yes\n".repeat(30);
function move(argv: string[], opts: { fail?: string; answers?: string; user?: string } = {}): Ran {
  writeFileSync(at("calls"), "");
  const r = spawnSync(bash, ["-c", program, "_", script, ...argv], {
    encoding: "utf8",
    input: opts.answers ?? YES,
    env: { ...process.env, MOZ_T: t, FAIL: opts.fail ?? "", SUDO_USER: opts.user ?? "" },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: read("calls").split("\n") };
}
const ok = (argv: string[], opts: Parameters<typeof move>[1] = {}): Ran => {
  const ran = move(argv, opts);
  expect(ran.stderr + String(ran.status)).toMatch(/0$/);
  return ran;
};
const EXPORT = ["export", "--shops", "K7Q42M", "--commit"];
const DRY = ["dry-run", "--launch-at", LAUNCH];
const IMPORT = ["import", "--launch-at", LAUNCH, "--commit", "--expect", DIGEST];
const ready = (): void => {
  ok(["start"]);
  ok(EXPORT);
};
/** The short name of each step, in order. */
const steps = (calls: string[]): string[] =>
  calls.map((c) => c.replace(/ (?:lock|role|worker|stdin)=.*/, "")).filter(Boolean);
const gone = (): void => {
  expect(read("role")).toBe("0");
  expect(existsSync(at("container"))).toBe(false);
};

describe("[P6-01] moz-shop-move: what it takes", () => {
  it.each([
    [[]],
    [["move"]],
    [["start", "production"]],
    [["export", "production", "--shops", "K7Q42M"]],
    [["export"]],
    [["export", "--shops", "K7Q42M;reboot"]],
    [["export", "--shops", "K7Q42M", "--exclude-user", "zoe@example.test"]],
    [["export", "--shops", "K7Q42M", "--list", "/tmp/x"]],
    [["import"]],
    [["import", "--launch-at", "tomorrow"]],
    [["import", "--launch-at", LAUNCH, "--commit"]],
    [["import", "--launch-at", LAUNCH, "--expect", DIGEST]],
    [["dry-run", "--launch-at", LAUNCH, "--commit", "--expect", DIGEST]],
    [["reconcile", "--commit"]],
    [["close-sign-in"]],
    [["clean-files", "--shops", "K7Q42M"]],
    [["finish", "--yes"]],
  ])("refuses %j with 64, does nothing and doesn't repeat it", (argv) => {
    const ran = move(argv);
    expect(ran.status).toBe(64);
    expect(ran.calls).toEqual([""]);
    expect(ran.stderr).not.toMatch(/zoe|reboot|tomorrow|--yes/);
  });

  it("each command has its one environment: read and close on staging, write on production", () => {
    ready();
    const where = (argv: string[]) =>
      ok(argv)
        .calls.filter((c) => c.includes(" run "))
        .map((c) => c.split(" ")[0]);
    expect(where(["export", "--shops", "K7Q42M"])).toEqual(["staging"]);
    // Both first ask staging who used a right there, and write to production alone.
    expect(where(DRY)).toEqual(["staging", "production"]);
    expect(where(IMPORT)).toEqual(["staging", "production"]);
    expect(read("calls")).toMatch(/^staging run .* reconcile$/m);
    expect(read("calls")).not.toMatch(/^staging run .* import /m);
    expect(where(["close-sign-in", "--admin", USER])).toEqual(["staging"]);
    expect(where(["reconcile"])).toEqual(["staging"]);
    expect(where(["clean-files", "--shops", USER])).toEqual(["production"]);
  });

  it("stops when the releases differ, or an image isn't its environment's", () => {
    ready();
    writeFileSync(at("data", "staging", "release-current"), `${"b".repeat(40)}\n`);
    for (const argv of [EXPORT, DRY, IMPORT]) {
      const ran = move(argv);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("same release");
      expect(steps(ran.calls)).toEqual([]);
    }
    // `start` destroys the old key and archive all the same, and makes no new key.
    const start = move(["start"]);
    expect(start.status).toBe(1);
    expect(start.stderr).toContain("same release");
    expect(steps(start.calls)).toEqual(["unmount"]);
    expect(existsSync(at("key"))).toBe(false);
    expect(readdirSync(at("state"))).toEqual([]);
    writeFileSync(at("data", "staging", "release-current"), `${SHA}\n`);
    state({ "image-env": "staging" });
    expect(move(DRY).stderr).toContain("isn't built for production");
  });

  it("a dry run is what you get without --commit", () => {
    ok(["start"]);
    const counts = ok(["export", "--shops", "K7Q42M", "--exclude-user", USER]);
    expect(counts.calls.join()).not.toContain("--commit");
    expect(existsSync(at("state", "archive"))).toBe(false);
    ok(EXPORT);
    const dry = ok(["import", "--launch-at", LAUNCH]);
    expect(dry.calls.join()).not.toContain("--commit");
    expect(dry.calls.join()).not.toMatch(/backup|stop worker/);
    expect(read("imported")).toBe("");
    for (const argv of [
      ["close-sign-in", "--admin", USER],
      ["clean-files", "--shops", USER],
    ])
      expect(ok(argv).calls.join()).not.toContain("--commit");
  });
});

describe("[P6-01] moz-shop-move: before real data [8]", () => {
  it.each([[EXPORT], [DRY], [["import", "--launch-at", LAUNCH]], [IMPORT]])(
    "%j asks every open point, and one that isn't 'yes' stops it with nothing done",
    (argv) => {
      ok(["start"]);
      if (argv !== EXPORT) ok(EXPORT);
      const eight = "yes\n".repeat(8);
      for (const answers of ["", "y\n".repeat(30), eight, `${"yes\n".repeat(6)}no\n${YES}`]) {
        const ran = move(argv, { answers });
        expect(ran.status).toBe(1);
        expect(ran.stderr).toMatch(/notice period/);
        expect(steps(ran.calls)).toEqual([]);
      }
      expect(ok(argv).stderr.match(/\[yes\/no\]/g)).toHaveLength(9);
    },
  );

  it("the answers are kept: time, who, which run and the statements' version, root-only, whatever is cleaned up later", () => {
    ok(["start"]);
    move(EXPORT, { answers: "yes\nno\n", user: "zoe" });
    expect(existsSync(at("record"))).toBe(false);
    ok(EXPORT, { user: "zoe" });
    ok(DRY);
    ok(IMPORT, { user: "zoe" });
    ok(["finish"]);
    ok(["forget"]);
    ok(["start"]);
    const lines = read("record", "answers").split("\n");
    const form =
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ operator=(.+) command=(.+) release=(.+) statements=[0-9a-f]{12} yes=9$/;
    expect(lines.map((l) => form.exec(l)?.slice(1))).toEqual([
      ["zoe", "export commit=yes", SHA],
      ["root", "dry-run commit=no", SHA],
      ["zoe", "import commit=yes", SHA],
    ]);
    expect(statSync(at("record")).mode & 0o777).toBe(0o700);
    expect(statSync(at("record", "answers")).mode & 0o777).toBe(0o600);
    expect(ok(["status"]).stderr).toMatch(/answers.*kept in/);
  });

  it("when the answers can't be kept, no data moves", () => {
    ok(["start"]);
    writeFileSync(at("record"), "");
    const ran = move(EXPORT);
    expect(ran.status).toBe(1);
    expect(steps(ran.calls)).toEqual([]);
  });

  it("without a terminal it refuses: no flag or variable answers for a person", () => {
    ready();
    state({ "no-terminal": "" });
    for (const argv of [DRY, IMPORT]) {
      const ran = move(argv);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("terminal");
      expect(steps(ran.calls)).toEqual([]);
    }
  });

  it("refuses while the host pipes core dumps to a program: `ulimit -c 0` doesn't stop those", () => {
    ready();
    state({ core: "|/usr/share/apport/apport %p" });
    for (const argv of [EXPORT, DRY, IMPORT]) expect(move(argv).stderr).toContain("core_pattern");
  });
});

describe("[P6-01] moz-shop-move: key and archive [6] [7]", () => {
  it("start makes a 32-byte key on ramfs; export hands it over on stdin and keeps archive and list root-only", () => {
    const start = ok(["start"]);
    expect(start.calls).toContain("mount");
    expect(statSync(at("key", "key")).size).toBe(32);
    expect(statSync(at("key", "key")).mode & 0o777).toBe(0o600);
    const key = readFileSync(at("key", "key"));
    const ran = ok(EXPORT);
    expect(ran.calls.filter((c) => c.includes(" run "))).toEqual([
      expect.stringMatching(
        /^staging run stdin=32 :: -f \S+\/shop-move\.yml run --rm .*--list \/out\/list$/,
      ),
    ]);
    for (const f of ["archive", "list"]) expect(statSync(at("state", f)).mode & 0o777).toBe(0o600);
    expect(statSync(at("state")).mode & 0o777).toBe(0o700);
    expect(read("state", "archive")).toBe("sealed archive");
    // Neither a call's arguments nor a printed line holds the key, in any common spelling.
    const said = `${ran.stdout}${ran.stderr}${ran.calls.join("\n")}`;
    for (const as of ["hex", "base64", "latin1"] as const)
      expect(said).not.toContain(key.toString(as));
    expect(ran.stdout).toBe("");
    expect(ok(DRY).calls.join()).toContain(
      `production run stdin=${String(32 + "sealed archive".length)} `,
    );
  });

  it("root takes over the container's folder before it reads the list, and takes only a plain file from it", () => {
    ok(["start"]);
    const calls = steps(ok(EXPORT).calls);
    expect(calls).toEqual(["staging run", "root only"]);
    writeFileSync(at("elsewhere"), listOf(SHOPS));
    rmSync(at("exported-list"));
    symlinkSync(at("elsewhere"), at("exported-list"));
    ok(["start"]);
    const ran = move(EXPORT);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("isn't a plain file");
    expect(readdirSync(at("state"))).toEqual([]);
  });

  it("no key without ramfs, and a key that is gone stops the import", () => {
    ready();
    rmSync(at("ramfs"));
    expect(move(DRY).stderr).toMatch(/key is gone.*start/);
    expect(steps(move(IMPORT).calls)).toEqual([]);
  });

  it("a failed export leaves no archive and no list; a second one needs a new start", () => {
    ok(["start"]);
    const ran = move(EXPORT, { fail: "export" });
    expect(ran.status).toBe(1);
    expect(readdirSync(at("state"))).toEqual([]);
    ok(EXPORT);
    expect(move(EXPORT).stderr).toContain("an archive is already there");
    const old = readFileSync(at("key", "key"));
    ok(["start"]);
    expect(readdirSync(at("state"))).toEqual([]);
    expect(readFileSync(at("key", "key")).equals(old)).toBe(false);
  });
});

describe("[P6-01] moz-shop-move: the role and the order [1] [4]", () => {
  it("dry run: reconcile, then the role is made under the deploy lock, used once and gone; the worker runs on", () => {
    ready();
    const ran = ok(DRY);
    expect(ran.calls).toContain("role create lock=held");
    expect(steps(ran.calls).map((s) => s.replace(/ run$/, " run"))).toEqual([
      "staging run",
      "role create",
      "production run",
      "import",
      "role drop",
    ]);
    expect(read("worker")).toBe("running");
    gone();
  });

  it("import: reconcile, worker stopped, role absent, backup with the lock free, then lock, role, import, drop; the worker stays stopped", () => {
    ready();
    const ran = ok(IMPORT);
    expect(steps(ran.calls)).toEqual([
      "staging run",
      "production stop worker",
      "backup",
      "role create",
      "production run",
      "import",
      "role drop",
    ]);
    expect(ran.calls).toContain("backup role=0 worker=exited lock=free");
    expect(ran.calls).toContain("role create lock=held");
    expect(ran.calls).toContain("import role=1 worker=exited");
    expect(ran.calls.join("\n")).toMatch(/-e MAINTENANCE=on .*--commit --expect 0a0a/);
    expect(ran.stderr).toMatch(/worker is stopped.*finish/);
    expect(read("worker")).toBe("exited");
    gone();
  });

  it("maintenance is read from the running Caddy and its env file; anything but 'on' in both stops it first", () => {
    ready();
    for (const env of [
      "APP_HOST=x\nMAINTENANCE=off",
      "APP_HOST=x",
      "MAINTENANCE=on\nMAINTENANCE=off",
      "XMAINTENANCE=on",
    ]) {
      state({ "caddy-env": env });
      const ran = move(IMPORT);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("maintenance");
      expect(steps(ran.calls)).toEqual([]);
    }
    state({ "caddy-env": "MAINTENANCE=on" });
    writeFileSync(at("etc", "production", "env", "caddy.env"), "MAINTENANCE='off'\n");
    expect(steps(move(IMPORT).calls)).toEqual([]);
    expect(read("worker")).toBe("running");
  });

  it.each([["erased"], ["email request"]])(
    "someone who %s on staging since the export stops the dry run and the real import before anything is touched",
    (kinds) => {
      ready();
      state({
        reconcile: `${OTHER} mute\n${USER} ${kinds}\nreconcile: 2 of 5 people changed`,
      });
      // A dry run too: what it rolls back still reaches production's WAL and backups.
      for (const argv of [DRY, IMPORT]) {
        const ran = move(argv, { fail: "reconcile" });
        expect(ran.status).toBe(1);
        expect(steps(ran.calls)).toEqual(["staging run"]);
        expect(ran.stderr).toContain(`${USER} ${kinds}`);
        expect(ran.stderr).toMatch(/export again/);
        expect(read("worker")).toBe("running");
        gone();
      }
    },
  );

  it("other changes don't stop the import: finish asks for them; a reconcile without an answer does", () => {
    ready();
    for (const [said, fail] of [
      ["shop-move: failed: Error", "reconcile"],
      ["reconcile: 1 of 5 people changed", "reconcile"],
      ["reconcile: 1 of 5 people changed", ""],
      ["", ""],
    ] as const) {
      state({ reconcile: said });
      for (const argv of [DRY, IMPORT]) {
        const ran = move(argv, { fail });
        expect(ran.status).toBe(1);
        expect(steps(ran.calls)).toEqual(["staging run"]);
      }
    }
    state({ reconcile: `${USER} email mute\nreconcile: 1 of 5 people changed` });
    ok(DRY, { fail: "reconcile" });
    expect(ok(IMPORT, { fail: "reconcile" }).stderr).toContain(`${USER} email mute`);
  });

  // Found by the rehearsal: moz-backup's gpg touches the terminal, and the import stood still with the worker stopped.
  it.each(["TTOU", "TTIN"])("a step that touches the terminal isn't stopped (SIG%s)", (signal) => {
    const late = path.join(t, "late");
    const child = `( sleep 2; echo late >"$1"; kill -CONT $$ ) & kill -${signal} $$; [[ -e $1 ]] || echo went on`;
    const program = `source "$1"; attended bash -c "$2" _ "$3"`;
    const r = spawnSync(bash, ["-c", program, "_", script, child, late], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe("went on");
  });

  it("a failed backup stops it: no role, no import", () => {
    ready();
    const ran = move(IMPORT, { fail: "backup" });
    expect(ran.status).toBe(1);
    expect(steps(ran.calls)).toEqual(["staging run", "production stop worker", "backup"]);
    expect(ran.stderr).toMatch(/worker is stopped/);
    gone();
  });

  it("a release between the backup and the lock: starts again, and gives up when it goes on", () => {
    ready();
    const once = ok(IMPORT, { fail: "deploy-once" });
    expect(steps(once.calls).filter((s) => s === "backup")).toHaveLength(2);
    expect(once.calls).toContain("import role=1 worker=exited");
    state({ imported: "" });
    const always = move(IMPORT, { fail: "deploy-always" });
    expect(always.status).toBe(1);
    expect(steps(always.calls)).not.toContain("role create");
    gone();
  });

  it.each([["import"], ["create"]])("%s fails: exit 1, and the role is gone", (fail) => {
    ready();
    for (const argv of [DRY, IMPORT]) {
      const ran = move(argv, { fail });
      expect(ran.status).toBe(1);
      expect(steps(ran.calls)).toContain("role drop");
      gone();
    }
  });

  it("a role that can't be dropped is said, with what to do, and never counts as done", () => {
    ready();
    const ran = move(DRY, { fail: "drop" });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toMatch(/moz_shop_import is still on production.*finish/s);
    const next = ok(DRY);
    expect(steps(next.calls)[0]).toBe("role drop");
    gone();
  });

  it("when Docker doesn't answer, nothing is taken for absent or stopped", () => {
    ready();
    const ran = move(IMPORT, { fail: "docker" });
    expect(ran.status).toBe(1);
    expect(steps(ran.calls)).toEqual([]);
    expect(ran.stderr).toMatch(/couldn't look/);
  });
});

/** Starts the import, waits until it is inside the container, sends the signal; resolves when the wrapper ended. */
async function cut(
  signal: NodeJS.Signals,
): Promise<{ stderr: string; code: number | null; ms: number }> {
  writeFileSync(at("calls"), "");
  const child = spawn(bash, ["-c", program, "_", script, ...IMPORT], {
    env: { ...process.env, MOZ_T: t, FAIL: "hang" },
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  child.stdin.end(YES);
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const until = Date.now() + 15_000;
  while (!existsSync(at("hanging")) && Date.now() < until)
    await new Promise((r) => setTimeout(r, 20));
  expect(existsSync(at("hanging"))).toBe(true);
  const from = Date.now();
  child.kill(signal);
  const code = await ended;
  return { stderr, code, ms: Date.now() - from };
}

describe("[P6-01] moz-shop-move: a run that is cut off", () => {
  it.each(["SIGTERM", "SIGHUP", "SIGINT"] as const)(
    "%s: the container goes first, then the role, at once; it says what is left",
    async (signal) => {
      ready();
      const ran = await cut(signal);
      expect(ran.code).toBeGreaterThan(128);
      expect(ran.ms).toBeLessThan(10_000);
      expect(steps(read("calls").split("\n")).slice(-2)).toEqual(["docker rm", "role drop"]);
      expect(read("calls")).toContain("docker rm role=1");
      expect(ran.stderr).toMatch(/worker is stopped/);
      gone();
    },
  );

  it("SIGKILL: status names the container, the role, the worker, key and archive; finish clears them", async () => {
    ready();
    await cut("SIGKILL");
    expect(read("role")).toBe("1");
    const status = ok(["status"]);
    expect(steps(status.calls)).toEqual([]);
    for (const what of [
      /container/,
      /moz_shop_import is still/,
      /worker is stopped/,
      /key/,
      /archive/,
    ])
      expect(status.stderr).toMatch(what);
    const done = ok(["finish"]);
    expect(steps(done.calls).slice(0, 2)).toEqual(["docker rm", "role drop"]);
    expect(read("worker")).toBe("running");
    expect(existsSync(at("key"))).toBe(false);
    expect(readdirSync(at("state"))).toEqual([]);
    expect(done.stderr).toContain("nothing is left to do");
    // The role is gone now, so nothing else would say that a backup taken beside it is no use.
    expect(done.stderr).toMatch(/can't be restored.*moz-backup run production/);
    expect(ok(["finish"]).stderr).not.toContain("moz-backup");
    gone();
  });

  it.each([["finish"], ["start"]])(
    "SIGKILL and then a staging deploy: %s still clears everything, by production's own release",
    async (command) => {
      ready();
      await cut("SIGKILL");
      expect(read("role")).toBe("1");
      writeFileSync(at("data", "staging", "release-current"), `${"b".repeat(40)}\n`);
      const ran = move([command]);
      expect(ran.stderr).not.toMatch(/^moz-shop-move: left:/m);
      expect(steps(ran.calls).slice(0, 2)).toEqual(["docker rm", "role drop"]);
      expect(steps(ran.calls)).toContain("production start worker");
      expect(read("worker")).toBe("running");
      expect(existsSync(at("key"))).toBe(false);
      expect(readdirSync(at("state"))).toEqual([]);
      gone();
      // Only `start` has something left to do that needs one release: a new key.
      expect(ran.status).toBe(command === "finish" ? 0 : 1);
      if (command === "start") expect(ran.stderr).toContain("same release");
    },
  );

  it("after a deploy on one side, each clean-up runs on its own environment's release", () => {
    ready();
    ok(IMPORT);
    const newer = "b".repeat(40);
    writeFileSync(at("data", "staging", "release-current"), `${newer}\n`);
    for (const argv of [["reconcile"], ["close-sign-in", "--admin", USER], ["finish"]])
      expect(ok(argv).calls.find((c) => c.includes(" run "))).toContain(
        `/releases/staging/${newer}/infra/compose/shop-move.yml`,
      );
    expect(read("worker")).toBe("running");
    expect(ok(["clean-files", "--shops", USER]).calls.join()).toContain(
      `/releases/production/${SHA}/infra/compose/shop-move.yml`,
    );
    // No release recorded is no answer.
    writeFileSync(at("data", "staging", "release-current"), "");
    const none = move(["reconcile"]);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("no release");
    expect(steps(none.calls)).toEqual([]);
  });

  it("two at once: the second is turned away", async () => {
    ready();
    const first = cut("SIGTERM");
    const until = Date.now() + 10_000;
    while (!existsSync(at("hanging")) && Date.now() < until)
      await new Promise((r) => setTimeout(r, 5));
    const r = spawnSync(bash, ["-c", program, "_", script, "finish"], {
      encoding: "utf8",
      input: YES,
      env: { ...process.env, MOZ_T: t, FAIL: "" },
    });
    // Either it came while the first held the lock, or after its clean end.
    if (r.status !== 0) expect(r.stderr).toContain("another moz-shop-move");
    await first;
    gone();
  });
});

describe("[P6-01] moz-shop-move: finish and forget [2]", () => {
  const imported = (): void => {
    ready();
    ok(IMPORT);
  };

  it("after an import: a clean reconcile and the sign-off, then the worker starts and key and archive go; the list stays", () => {
    imported();
    const ran = ok(["finish"]);
    expect(steps(ran.calls)).toEqual(["staging run", "production start worker", "unmount"]);
    expect(readdirSync(at("state"))).toEqual(["list"]);
    expect(ran.stderr).toMatch(/list.*forget/);
    expect(move(["forget"], { answers: "no\n" }).status).toBe(1);
    ok(["forget"]);
    expect(readdirSync(at("state"))).toEqual([]);
  });

  it("each change on staging must be marked applied; a no, or no sign-off, leaves everything as it is", () => {
    imported();
    state({ reconcile: `${USER} email mute\n${OTHER} erased\nreconcile: 2 of 5 people changed` });
    for (const answers of ["", "yes\nno\nyes\n", "yes\nyes\nno\n"]) {
      const ran = move(["finish"], { answers, fail: "reconcile" });
      expect(ran.status).toBe(1);
      expect(read("worker")).toBe("exited");
      expect(existsSync(at("state", "archive"))).toBe(true);
    }
    const ran = ok(["finish"], { answers: "yes\nyes\nyes\n", fail: "reconcile" });
    expect(ran.stderr).toContain(`${OTHER} erased`);
    expect(read("worker")).toBe("running");
  });

  it("the sign-off says how many can still sign in on staging, and doesn't go on without that number", () => {
    imported();
    state({ "sign-ins": "" });
    const without = move(["finish"]);
    expect(without.status).toBe(1);
    expect(read("worker")).toBe("exited");
    state({ "sign-ins": "sign-ins: 17 of 40 still open on staging" });
    const asked = move(["finish"], { answers: "no\n" });
    expect(asked.status).toBe(1);
    expect(asked.stderr).toMatch(/17 of 40 .*still sign in on staging.*\[yes\/no\]/);
    ok(["finish"]);
  });

  it("a reconcile that failed, or whose lines don't add up, is no answer", () => {
    imported();
    for (const said of [
      "shop-move: failed: Error",
      `${USER} email\nreconcile: 2 of 5 people changed`,
      "",
    ]) {
      state({ reconcile: said });
      expect(move(["finish"], { fail: "reconcile" }).status).toBe(1);
      expect(read("worker")).toBe("exited");
    }
    rmSync(at("state", "list"));
    expect(move(["finish"]).stderr).toContain("list is gone");
  });

  it("nothing imported: it puts everything back without a reconcile", () => {
    ready();
    state({ worker: "exited" });
    const ran = ok(["finish"]);
    expect(steps(ran.calls)).toEqual(["unmount", "production start worker"]);
    expect(readdirSync(at("state"))).toEqual([]);
  });

  it.each([[["finish"]], [["start"]]])(
    "nothing imported and the worker won't start: %j destroys key and archive all the same, and can run again",
    (argv) => {
      // An earlier move's rows: without the list nobody could say whose the archive is.
      state({ imported: EARLIER });
      ready();
      state({ worker: "exited" });
      const ran = move(argv, { fail: "worker" });
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("worker didn't start");
      expect(existsSync(at("key"))).toBe(false);
      expect(readdirSync(at("state"))).toEqual([]);
      ok(argv);
      expect(read("worker")).toBe("running");
    },
  );

  it("imported and the worker won't start: finish keeps the list and can run again", () => {
    imported();
    expect(move(["finish"], { fail: "worker" }).status).toBe(1);
    expect(existsSync(at("state", "list"))).toBe(true);
    ok(["finish"]);
    expect(readdirSync(at("state"))).toEqual(["list"]);
  });

  it("close-sign-in --commit asks whether the named admin agreed, and passes on who runs it", () => {
    ready();
    ok(IMPORT);
    const close = ["close-sign-in", "--admin", USER, "--commit"];
    const no = move(close, { answers: "no\n" });
    expect(no.status).toBe(1);
    expect(no.stderr).toContain(`Admin ${USER}`);
    expect(steps(no.calls)).toEqual([]);
    state({ "no-terminal": "" });
    expect(move(close).stderr).toContain("terminal");
    rmSync(at("no-terminal"));
    expect(ok(close, { user: "zoe" }).calls.join()).toMatch(/--commit --operator zoe$/);
    expect(ok(close).calls.join()).toMatch(/--operator root$/);
    // What sudo says is checked, not trusted, and never repeated.
    const odd = move(close, { user: "zoe; reboot" });
    expect(odd.status).toBe(1);
    expect(odd.stderr).not.toContain("reboot");
    expect(steps(odd.calls)).toEqual([]);
  });

  it("[P6-01] close-sign-in --accept: ids only, only with --commit, and asked by id before anything runs", () => {
    ready();
    ok(IMPORT);
    const base = ["close-sign-in", "--admin", USER];
    for (const argv of [
      [...base, "--accept", USER],
      [...base, "--commit", "--accept", "zoe@example.test"],
      [...base, "--commit", "--accept", `${USER},`],
    ])
      expect(move(argv).status).toBe(64);
    const accept = [...base, "--commit", "--accept", `${USER},${USER}`];
    // Yes to the admin's question, no to the accounts that stay open.
    const no = move(accept, { answers: "yes\nno\n" });
    expect(no.status).toBe(1);
    expect(no.stderr).toContain(`stay open on staging, as decided: ${USER},${USER}`);
    expect(steps(no.calls)).toEqual([]);
    expect(ok(accept, { answers: "yes\nyes\n", user: "zoe" }).calls.join()).toMatch(
      new RegExp(`--admin ${USER} --accept ${USER},${USER} --commit --operator zoe$`),
    );
  });

  it("start refuses while an imported archive waits for finish; close-sign-in --commit waits for the import", () => {
    ready();
    const close = ["close-sign-in", "--admin", USER, "--commit"];
    expect(move(close).status).toBe(1);
    ok(IMPORT);
    ok(close);
    expect(move(["start"]).stderr).toContain("finish");
    expect(existsSync(at("state", "archive"))).toBe(true);
  });
});

describe("[P6-01] moz-shop-move: whose import it is", () => {
  const close = ["close-sign-in", "--admin", USER, "--commit"];

  it("start keeps the list of a finished move: reconcile, then forget first", () => {
    ready();
    ok(IMPORT);
    ok(["finish"]);
    const list = read("state", "list");
    const ran = move(["start"]);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toMatch(/reconcile, then forget/);
    expect(read("state", "list")).toBe(list);
    expect(existsSync(at("key"))).toBe(false);
    ok(["forget"]);
    ok(["start"]);
  });

  it("an earlier move's shops don't count: this one's list decides", () => {
    state({ imported: EARLIER });
    ready();
    const ran = move(close);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("nothing is imported yet");
    expect(steps(ran.calls)).toEqual([]);
    // Never imported: a new start may replace it, and finish asks for no sign-off.
    ok(["start"]);
    ok(EXPORT);
    state({ worker: "exited" });
    const done = ok(["finish"], { answers: "" });
    expect(steps(done.calls)).toEqual(["unmount", "production start worker"]);
    expect(readdirSync(at("state"))).toEqual([]);
  });

  it("when production's database doesn't answer, nothing is taken for imported or not", () => {
    ready();
    const imported = (yes: boolean) => {
      state({ imported: yes ? SHOPS.join("\n") : "" });
    };
    for (const was of [false, true]) {
      imported(was);
      for (const argv of [close, ["start"], ["finish"]]) {
        const ran = move(argv, { fail: "audit" });
        expect(ran.status).toBe(1);
        expect(ran.stderr).toContain("couldn't look at production's audit log");
        expect(steps(ran.calls)).toEqual([]);
        expect(readdirSync(at("state")).sort()).toEqual(["archive", "list"]);
        expect(existsSync(at("key", "key"))).toBe(true);
      }
    }
  });

  // An import is one transaction and refuses such an archive, so this one was never imported.
  it.each([[["finish"]], [["start"]]])(
    "a shop of an earlier move among the new ones: close-sign-in refuses, %j clears it away without a sign-off",
    (argv) => {
      state({ imported: SHOPS[0] ?? "" });
      ready();
      const ran = move(close);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("only some of this move's shops");
      expect(steps(ran.calls)).toEqual([]);
      expect(readdirSync(at("state")).sort()).toEqual(["archive", "list"]);
      state({ worker: "exited" });
      const cleared = ok(argv, { answers: "" });
      expect(steps(cleared.calls)).toContain("unmount");
      expect(read("worker")).toBe("running");
      expect(readdirSync(at("state"))).toEqual([]);
      expect(existsSync(at("key", "key"))).toBe(argv[0] === "start");
    },
  );

  it("a list it can't read: it stops and changes nothing", () => {
    ready();
    for (const list of [
      "list",
      '{"format":2,"shops":["x\' OR 1=1"],"people":[]}',
      JSON.stringify({ format: 1, shops: [USER], people: [] }),
      "",
    ]) {
      writeFileSync(at("state", "list"), list);
      const ran = move(close);
      expect(ran.status).toBe(1);
      expect(steps(ran.calls)).toEqual([]);
      if (list !== "") expect(move(["start"]).stderr).toContain("the list isn't one");
    }
  });
});

describe("[P6-01] moz-shop-move: nothing installs or starts it", () => {
  it("harden.sh, moz-deploy, sudoers and the systemd units don't name it", () => {
    const host = path.dirname(script);
    const files = readdirSync(host, { recursive: true, withFileTypes: true }).filter((f) =>
      f.isFile(),
    );
    for (const f of files) {
      if (f.name === "moz-shop-move") continue;
      expect(readFileSync(path.join(f.parentPath, f.name), "utf8"), f.name).not.toContain(
        "moz-shop-move",
      );
    }
  });
});
