/**
 * The rebuild-and-restore rehearsal (P5-12 step K, criterion 1; docs/plans/p5-12.md "Step K"): a bare Ubuntu 24.04
 * machine becomes a working host from infra/, gets its database back from the encrypted backups up to a chosen
 * point, replays the outbox and passes a smoke check; every phase is timed, RTO and RPO are printed.
 *
 *   pnpm exec tsx scripts/rehearsal.ts [--sha <commit>] [--keep]
 *       Generated data only: a throwaway key and a local bucket. An "old" host is built first, given data and
 *       backups, and cut off like a power failure; the "new" one is then rebuilt from what the bucket holds.
 *   pbpaste | pnpm exec tsx scripts/rehearsal.ts --source staging --key-file - --target-time <ISO> \
 *     --secrets-file <file> [--sha <commit>]
 *       Staging's real backups, read with the read-only R2 token (R2_RESTORE_*, as backup:verify). Human only.
 *
 * Needs Lima (`brew install lima`), Docker Desktop and gpg. The machine is the Lima instance `moz-rehearsal`
 * (4 CPUs, 4 GB; infra/rehearsal/lima.yaml), created and deleted here; MinIO and Mailpit stand in for R2 and the
 * email providers in two containers of their own. The app image is built with APP_ENV=test, the only one that may
 * use SMTP, so no copy of it can reach a real provider, and infra/rehearsal/isolate.sh cuts its containers off
 * from everything but the two stand-ins. The VPS, staging, R2 and GitHub are never contacted (R2: `staging` only).
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { verifyPitr } from "./backup-pitr";
import { type RestoreSource, restoreSource, verifyBackup } from "./backup-verify";
import { gpgPath } from "./lib/backup-common";
import {
  DUMMY_TUNNEL_TOKEN,
  duration,
  exactRegex,
  parseRehearsalArgs,
  parseSecrets,
  type Phase,
  probeProblems,
  type ProbeKind,
  PROBES,
  publishesNoPort,
  type RehearsalArgs,
  REPLAY_MARGIN_MS,
  report,
  restoreProblems,
  type Snapshot,
  standInTunnel,
  swapConstant,
  tallyProbes,
} from "./lib/rehearsal";
import { hostPostgresImage, restoreHost, type SshHost, withHostDocker } from "./restore-host";
import { isDirectRun } from "../src/lib/is-direct-run";

const VM = "moz-rehearsal";
const MINIO = "moz-rehearsal-minio";
const MAILPIT = "moz-rehearsal-mailpit";
const MINIO_PORT = 19000;
const SMTP_PORT = 11025;
const MAIL_API_PORT = 18025;
/** The laptop as the VM's user-mode network shows it. */
const LAPTOP = "192.168.5.2";
const APP_HOST = "rehearsal.example.com";
const ENV = "staging";
const PG = `moz-${ENV}-postgres-1`;
const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, ".artifacts", "rehearsal");
const SECRET_NAMES = ["AUTH_SECRET", "DATA_ENCRYPTION_KEY", "BLIND_INDEX_KEY", "MEMBER_QR_SIGNING_KEY"]; // prettier-ignore

const say = (line: string): void => {
  process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${line}\n`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function run(
  cmd: string,
  args: string[],
  input?: string | Buffer,
  timeoutMs = 20 * 60_000,
  withStderr = false,
): string {
  const r = spawnSync(cmd, args, { input, timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    const tail = `${r.stdout.toString()}\n${r.stderr.toString()}`.trim().split("\n").slice(-12);
    throw new Error(`${cmd} ${args[0] ?? ""} failed (${String(r.status ?? r.signal)}):\n${tail.join("\n")}`); // prettier-ignore
  }
  return r.stdout.toString() + (withStderr ? r.stderr.toString() : "");
}
const quiet = (cmd: string, args: string[]) =>
  spawnSync(cmd, args, { stdio: "ignore" }).status === 0;

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  ms: number,
  every = 2_000,
) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(every);
  }
  throw new Error(`timed out after ${duration(ms)} waiting for ${what}`);
}

/** Everything one run makes: secrets and keys in a private temp directory, removed at the end. */
export class Rehearsal {
  readonly tmp = mkdtempSync(path.join(tmpdir(), "moz-rehearsal-"));
  readonly infra = path.join(this.tmp, "infra");
  readonly ssh: SshHost = { dest: "vm", config: path.join(this.tmp, "ssh.config") };
  readonly phases: Phase[] = [];
  /** GitHub's secrets outlive a VPS: both hosts get the same ones. */
  readonly secrets: Record<string, string>;
  readonly ownerPassword = randomBytes(32).toString("hex");
  readonly healthToken = randomBytes(24).toString("hex");
  readonly writer = {
    id: randomBytes(16).toString("hex"),
    secret: randomBytes(32).toString("hex"),
  };
  readonly reader = {
    id: randomBytes(16).toString("hex"),
    secret: randomBytes(32).toString("hex"),
  };
  readonly app = { id: randomBytes(16).toString("hex"), secret: randomBytes(32).toString("hex") };
  readonly minioRoot = { id: "rehearsal", secret: randomBytes(24).toString("hex") };
  readonly archive: string;
  keyFile = "";
  rpo: number | null = null;

  constructor(
    readonly args: RehearsalArgs,
    readonly sha: string,
  ) {
    this.archive = path.join(OUT, `image-${sha}-${process.arch}.tar.zst`);
    const given = args.secretsFile
      ? parseSecrets(readFileSync(args.secretsFile, "utf8"), SECRET_NAMES)
      : {};
    this.secrets = Object.fromEntries(
      SECRET_NAMES.map((n) => [n, given[n] ?? randomBytes(32).toString("base64")]),
    );
  }

  async phase<T>(name: string, rto: boolean, body: () => Promise<T> | T): Promise<T> {
    say(`${name} …`);
    const start = Date.now();
    const result = await body();
    this.phases.push({ name, ms: Date.now() - start, rto });
    say(`${name}: ${duration(Date.now() - start)}`);
    return result;
  }

  /** A script on the VM as root, over the shared connection. */
  root(script: string, input = "", timeoutMs?: number): string {
    // The script goes in argv (it holds no secret), so stdin is free for what does.
    const quoted = `'${script.replaceAll("'", `'\\''`)}'`;
    return run("ssh", ["-F", this.ssh.config ?? "", "vm", `sudo -n bash -euo pipefail -c ${quoted}`], input, timeoutMs); // prettier-ignore
  }
  /** One request as CI's `deploy` user: the forced command on the host, secrets on stdin. */
  deploy(request: string, input = "", timeoutMs?: number): string {
    return run("ssh", ["-F", this.ssh.config ?? "", "ci", request], input, timeoutMs);
  }
  sql(query: string, db = "moz"): string {
    return this.root(`docker exec -i -u postgres ${PG} psql -X -q -A -t -v ON_ERROR_STOP=1 -d ${db}`, query).trim(); // prettier-ignore
  }

  // --- The laptop's side ----------------------------------------------------------------------------------------

  /** The files at the commit under test, with the rehearsal's keys in place of the developers' and CI's. */
  prepareFiles(): void {
    mkdirSync(OUT, { recursive: true });
    const tar = path.join(this.tmp, "repo.tar");
    run("git", ["-C", ROOT, "archive", "--format=tar", "-o", tar, this.sha]);
    run("tar", ["-xf", tar, "-C", this.tmp, "infra"]);
    // The rehearsal's own files are this checkout's, whatever commit it rebuilds.
    cpSync(path.join(ROOT, "infra", "rehearsal"), path.join(this.infra, "rehearsal"), {
      recursive: true,
    });
    run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "rehearsal-ci", "-f", path.join(this.tmp, "ci")]); // prettier-ignore
    const files = path.join(this.infra, "host", "files");
    for (const f of readdirSync(path.join(files, "admins"))) rmSync(path.join(files, "admins", f));
    copyFileSync(path.join(homedir(), ".lima", "_config", "user.pub"), path.join(files, "admins", "rehearsal.pub")); // prettier-ignore
    copyFileSync(path.join(this.tmp, "ci.pub"), path.join(files, "deploy_ci.pub"));
  }

  /** Generated data: a throwaway key pair and bucket, and host scripts that accept only those. */
  makeBackupKey(): RestoreSource {
    const home = path.join(this.tmp, "gnupg");
    mkdirSync(home, { mode: 0o700 });
    const gpg = (...args: string[]) =>
      run("gpg", ["--homedir", gpgPath(home), "--batch", "--pinentry-mode", "loopback", "--passphrase", "", ...args]); // prettier-ignore
    gpg(
      "--quick-gen-key",
      "Moz rehearsal <rehearsal@example.invalid>",
      "default",
      "default",
      "never",
    );
    const fingerprint =
      /^fpr:+([0-9A-F]{40}):/m.exec(gpg("--with-colons", "--list-keys"))?.[1] ?? "";
    this.keyFile = path.join(this.tmp, "secret.asc");
    writeFileSync(this.keyFile, gpg("--armor", "--export-secret-keys", fingerprint), {
      mode: 0o600,
    });
    writeFileSync(path.join(this.infra, "backup", "moz-backup-public.asc"), gpg("--armor", "--export", fingerprint)); // prettier-ignore
    const swap = (file: string, key: string) => {
      const at = path.join(this.infra, "host", file);
      const text = swapConstant(readFileSync(at, "utf8"), key, fingerprint);
      writeFileSync(at, swapConstant(text, "R2_ENDPOINT_RE", exactRegex(`http://${LAPTOP}:${String(MINIO_PORT)}`))); // prettier-ignore
    };
    swap("moz-backup", "PUBKEY_FPR");
    swap("moz-deploy", "BACKUP_KEY_FPR");
    return {
      constants: {
        endpoint: `http://127.0.0.1:${String(MINIO_PORT)}`,
        region: "auto",
        bucket: `moz-backups-${ENV}`,
        fingerprint,
        versioned: false,
      },
      credentials: { accessKeyId: this.reader.id, secretAccessKey: this.reader.secret },
    };
  }

  async startStandIns(): Promise<void> {
    const compose = readFileSync(path.join(ROOT, "infra", "docker-compose.dev.yml"), "utf8");
    const image = (name: string) =>
      [...compose.matchAll(/image: (\S+)/g)].map((m) => m[1]).find((i) => i?.includes(name)) ??
      ((): never => {
        throw new Error(`no ${name} image in docker-compose.dev.yml`);
      })();
    this.stopStandIns();
    const envFile = path.join(this.tmp, "minio.env");
    writeFileSync(envFile, `MINIO_ROOT_USER=${this.minioRoot.id}\nMINIO_ROOT_PASSWORD=${this.minioRoot.secret}\n`, { mode: 0o600 }); // prettier-ignore
    run("docker", ["run", "-d", "--name", MINIO, "--env-file", envFile, "-p", `127.0.0.1:${String(MINIO_PORT)}:9000`, image("minio"), "server", "/data"]); // prettier-ignore
    run("docker", ["run", "-d", "--name", MAILPIT, "-e", "MP_MAX_MESSAGES=5000", "-e", "MP_SMTP_DISABLE_RDNS=true", "-p", `127.0.0.1:${String(SMTP_PORT)}:1025`, "-p", `127.0.0.1:${String(MAIL_API_PORT)}:8025`, image("mailpit")]); // prettier-ignore
    const mc = (command: string, input = "") =>
      run("docker", ["exec", "-i", MINIO, "sh", "-c", `export MC_CONFIG_DIR=/tmp/.mc; { read -r MC_HOST_l; export MC_HOST_l; } && ${command}`], `http://${this.minioRoot.id}:${this.minioRoot.secret}@127.0.0.1:9000\n${input}`); // prettier-ignore
    await until("MinIO", () => {
      try {
        mc("mc ls l");
        return true;
      } catch {
        return false;
      }
    }, 60_000); // prettier-ignore
    mc(
      `mc mb l/moz-backups-${ENV} l/moz-rewards l/moz-rewards-private && mc mb --with-lock l/moz-audit`,
    );
    // Like the real tokens: backups are written and read but never deleted (R2: the bucket lock), the laptop only
    // reads them, and the app has its own token for its two buckets.
    const policy = (actions: string[], buckets: string[]) =>
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["s3:ListBucket"],
            Resource: buckets.map((b) => `arn:aws:s3:::${b}`),
          },
          { Effect: "Allow", Action: actions, Resource: buckets.map((b) => `arn:aws:s3:::${b}/*`) },
        ],
      });
    for (const [name, user, buckets, actions] of [
      ["writer", this.writer, ["moz-backups-*"], ["s3:PutObject", "s3:GetObject"]],
      ["reader", this.reader, ["moz-backups-*"], ["s3:GetObject"]],
      [
        "app",
        this.app,
        ["moz-rewards*", "moz-audit"],
        ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      ],
    ] as const) {
      mc(
        `cat > /tmp/${name}.json && mc admin policy create l ${name} /tmp/${name}.json >/dev/null`,
        policy([...actions], [...buckets]),
      );
      mc(`{ read -r U; read -r S; } && mc admin user add l "$U" "$S" >/dev/null && mc admin policy attach l ${name} --user "$U" >/dev/null`, `${user.id}\n${user.secret}\n`); // prettier-ignore
    }
  }
  stopStandIns(): void {
    for (const name of [MINIO, MAILPIT]) quiet("docker", ["rm", "-fv", name]);
  }

  async mails(): Promise<string[]> {
    const api = `http://127.0.0.1:${String(MAIL_API_PORT)}/api/v1`;
    const list = (await (await fetch(`${api}/messages?limit=5000`)).json()) as { messages: { ID: string; Subject: string }[] }; // prettier-ignore
    const texts: string[] = [];
    for (const m of list.messages.filter((x) => x.Subject.includes("error.unexpected")))
      texts.push(((await (await fetch(`${api}/message/${m.ID}`)).json()) as { Text: string }).Text);
    return texts;
  }

  // --- The machine ----------------------------------------------------------------------------------------------

  createVm(): void {
    run("limactl", ["start", "--name", VM, "--tty=false", path.join(ROOT, "infra", "rehearsal", "lima.yaml")]); // prettier-ignore
    this.configureSsh();
  }
  configureSsh(): void {
    const listed = run("limactl", ["list", "--json", VM]).trim();
    const port = (JSON.parse(listed) as { sshLocalPort: number }).sshLocalPort;
    const lima = path.join(homedir(), ".lima");
    const host = (name: string, user: string, key: string) =>
      [
        `Host ${name}`,
        "  HostName 127.0.0.1",
        `  Port ${String(port)}`,
        `  User ${user}`,
        `  IdentityFile ${key}`,
        "  IdentitiesOnly yes",
        "  BatchMode yes",
        "  StrictHostKeyChecking yes",
        `  UserKnownHostsFile ${path.join(lima, VM, "ssh.known_hosts")}`,
        `  HostKeyAlias lima-${VM}`,
        "  ServerAliveInterval 30",
        "  ControlMaster auto",
        `  ControlPath ${path.join(this.tmp, "c-%n")}`,
        "  ControlPersist 20m",
        "  LogLevel ERROR",
      ].join("\n");
    writeFileSync(this.ssh.config ?? "", `${host("vm", "rehearsal", path.join(lima, "_config", "user"))}\n${host("ci", "deploy", path.join(this.tmp, "ci"))}\n`); // prettier-ignore
  }
  closeSsh(): void {
    for (const h of ["vm", "ci"]) quiet("ssh", ["-F", this.ssh.config ?? "", "-O", "exit", h]);
  }
  deleteVm(): void {
    this.closeSsh();
    quiet("limactl", ["delete", "--force", VM]);
  }

  harden(): string {
    // COPYFILE_DISABLE: macOS tar would add `._*` files, and moz-deploy names the Postgres image after the folder's hash.
    const tar = run("bash", [
      "-c",
      'COPYFILE_DISABLE=1 tar --no-xattrs -C "$1" -cf - infra | base64',
      "_",
      this.tmp,
    ]);
    run("ssh", ["-F", this.ssh.config ?? "", "vm", "rm -rf moz-infra infra && base64 -d | tar -xf - && mv infra moz-infra"], tar); // prettier-ignore
    const out = this.root("bash /home/rehearsal/moz-infra/host/harden.sh", "", 30 * 60_000);
    // A new login under the new sshd policy, not the connection that was already open.
    this.closeSsh();
    this.root("true");
    return out.trim().split("\n").at(-1) ?? "";
  }

  /** The app image for this commit: built on the VM (GitHub's runner does it for a real host), kept as an archive. */
  async buildImage(timed: boolean): Promise<void> {
    // Only the old host may reuse an earlier one: whatever counts towards RTO is done for real.
    if (!timed && existsSync(this.archive)) {
      say(`image archive ${path.basename(this.archive)} is already there`);
      return;
    }
    const image = `moz-rewards-${ENV}:${this.sha}`;
    const repo = openSync(path.join(this.tmp, "repo.tar"), "r");
    const sent = spawnSync("ssh", ["-F", this.ssh.config ?? "", "vm", "rm -rf build && mkdir build && tar -xf - -C build"], { stdio: [repo, "ignore", "inherit"] }); // prettier-ignore
    if (sent.status !== 0) throw new Error("could not send the source to the VM");
    // No Cloudflare here: the release's own Compose file, inside the image, gets a stand-in Tunnel (step F).
    const staging = readFileSync(path.join(this.infra, "compose", "staging.yml"), "utf8");
    run("ssh", ["-F", this.ssh.config ?? "", "vm", "cat > build/infra/compose/staging.yml"], standInTunnel(staging)); // prettier-ignore
    this.root(`docker build -q --build-arg APP_ENV=test -t ${image} /home/rehearsal/build >/dev/null`, "", 45 * 60_000); // prettier-ignore
    const part = `${this.archive}.part`;
    const out = openSync(part, "w");
    const child = spawn("ssh", ["-F", this.ssh.config ?? "", "vm", `sudo -n docker save ${image} | zstd -T0 -3 -q`], { stdio: ["ignore", out, "inherit"] }); // prettier-ignore
    const code = await new Promise((resolve) => child.on("close", resolve));
    if (code !== 0) throw new Error("could not save the image");
    renameSync(part, this.archive);
    // The host gets it the way a deploy brings it: `moz-deploy load`.
    this.root(`docker image rm ${image} >/dev/null; docker builder prune -af >/dev/null; rm -rf /home/rehearsal/build`); // prettier-ignore
  }

  loadImage(): void {
    const archive = openSync(this.archive, "r");
    const r = spawnSync("ssh", ["-F", this.ssh.config ?? "", "ci", `load ${ENV} ${this.sha}`], { stdio: [archive, "ignore", "pipe"] }); // prettier-ignore
    if (r.status !== 0) throw new Error(`moz-deploy load: ${r.stderr.toString().trim()}`);
  }

  isolate(): void {
    say(this.root(`bash /home/rehearsal/moz-infra/rehearsal/isolate.sh ${LAPTOP} ${String(MINIO_PORT)},${String(SMTP_PORT)}`).trim()); // prettier-ignore
    // Proof, from a container: the internet and the laptop's own dev database are out of reach, the stand-in isn't.
    const probe = (to: string) =>
      this.root(`docker run --rm --entrypoint node moz-rewards-${ENV}:${this.sha} -e 'const s=require("net").connect(${to.split(":")[1] ?? ""},"${to.split(":")[0] ?? ""}");s.setTimeout(4000,()=>{console.log("blocked");process.exit()});s.on("connect",()=>{console.log("open");process.exit()});s.on("error",()=>{console.log("blocked");process.exit()})'`).trim(); // prettier-ignore
    const got = [`${LAPTOP}:${String(MINIO_PORT)}`, "1.1.1.1:443", `${LAPTOP}:5432`].map(probe);
    if (got.join() !== "open,blocked,blocked") throw new Error(`isolation: ${got.join()}`);
  }

  initEnv(): void {
    this.root(`/usr/local/sbin/moz-deploy init-env ${ENV}`);
    const app = [
      "APP_URL=http://localhost:3000",
      "REDIS_KEY_PREFIX=stg:",
      "TRUSTED_PROXY=cloudflare",
      "EMAIL_PROVIDER=smtp",
      `SMTP_HOST=${LAPTOP}`,
      `SMTP_PORT=${String(SMTP_PORT)}`,
      "EMAIL_FROM=Moz Rewards <hello@example.co.uk>",
      "ALERT_EMAILS=rehearsal@example.invalid",
      "LOG_LEVEL=info",
      `HEALTH_TOKEN=${this.healthToken}`,
      `S3_ENDPOINT=http://${LAPTOP}:${String(MINIO_PORT)}`,
      "S3_REGION=auto",
      "S3_FORCE_PATH_STYLE=true",
      `S3_ACCESS_KEY_ID=${this.app.id}`,
      `S3_SECRET_ACCESS_KEY=${this.app.secret}`,
      "S3_BUCKET=moz-rewards",
      "S3_PRIVATE_BUCKET=moz-rewards-private",
      ...SECRET_NAMES.map((n) => `${n}=${this.secrets[n] ?? ""}`),
    ].join("\n");
    this.deploy(`write-env ${ENV} web`, `${app}\n`);
    this.deploy(`write-env ${ENV} worker`, `${app}\n`);
    const caddy = /CADDY_IMAGE=(\S+)/.exec(readFileSync(path.join(this.infra, "host", "moz-deploy"), "utf8"))?.[1]; // prettier-ignore
    const hash = this.root(`docker run --rm -i --network none ${caddy ?? ""} caddy hash-password`, `${randomBytes(16).toString("hex")}\n`).trim(); // prettier-ignore
    this.deploy(`write-env ${ENV} caddy`, `APP_HOST=${APP_HOST}\nBASIC_AUTH_USER=moz\nBASIC_AUTH_HASH=${hash}\n`); // prettier-ignore
    this.deploy(`write-env ${ENV} origin-tls`, this.originPair());
    this.deploy(`write-env ${ENV} cloudflared`, `TUNNEL_TOKEN=${DUMMY_TUNNEL_TOKEN}\n`);
  }

  /** A certificate shaped like Cloudflare's Origin CA ones (moz-deploy checks the issuer), from a throwaway CA. */
  private originPair(): string {
    const at = (f: string) => path.join(this.tmp, f);
    if (!existsSync(at("origin.crt"))) {
      // RSA: macOS's LibreSSL writes EC keys with explicit curve parameters, which moz-deploy rightly refuses.
      const newKey = ["-newkey", "rsa:2048", "-nodes"];
      run("openssl", ["req", "-x509", ...newKey, "-days", "100", "-subj", "/C=US/O=CloudFlare, Inc./OU=CloudFlare Origin SSL Certificate Authority", "-keyout", at("cf.key"), "-out", at("cf.crt")]); // prettier-ignore
      run("openssl", ["req", ...newKey, "-subj", "/CN=CloudFlare Origin Certificate", "-keyout", at("origin.key"), "-out", at("origin.csr")]); // prettier-ignore
      writeFileSync(at("origin.ext"), `subjectAltName=DNS:${APP_HOST}\n`);
      run("openssl", ["x509", "-req", "-in", at("origin.csr"), "-CA", at("cf.crt"), "-CAkey", at("cf.key"), "-CAcreateserial", "-days", "90", "-extfile", at("origin.ext"), "-out", at("origin.crt")]); // prettier-ignore
    }
    return readFileSync(at("origin.crt"), "utf8") + readFileSync(at("origin.key"), "utf8");
  }

  /**
   * The real order (RUNBOOK §54): the Tunnel serves the hostname, the origin firewall is closed, then comes the release
   * that publishes no 443; moz-deploy refuses it otherwise. On a new host nothing runs yet, so `close` asks for no
   * connected Tunnel. An older commit (--sha) that still publishes 443 keeps the firewall open, as staging had it.
   */
  private closeOrigin(): void {
    const read = (f: string) => readFileSync(path.join(this.infra, "compose", f), "utf8");
    if (!publishesNoPort(read("compose.yml"), read(`${ENV}.yml`))) return;
    this.root("/usr/local/sbin/moz-origin-firewall close");
    say("the origin firewall is closed");
  }

  release(): void {
    this.closeOrigin();
    const log = run("ssh", ["-F", this.ssh.config ?? "", "ci", `release ${ENV} ${this.sha}`], `${this.ownerPassword}\n`, 30 * 60_000, true); // prettier-ignore
    for (const line of log.split("\n"))
      if (line.startsWith("demo sign-in check:")) say(`  ${line}`);
  }

  backupsOn(): void {
    this.deploy(`write-env ${ENV} backup`, `R2_ENDPOINT=http://${LAPTOP}:${String(MINIO_PORT)}\nR2_ACCESS_KEY_ID=${this.writer.id}\nR2_SECRET_ACCESS_KEY=${this.writer.secret}\n`); // prettier-ignore
    this.root(`/usr/local/sbin/moz-backup wal-on ${ENV} && /usr/local/sbin/moz-backup run ${ENV}`);
  }

  // --- The data that proves it ------------------------------------------------------------------------------------

  /** `lost`: marked dispatched, never in Redis, as a job is when its host dies between the relay and the worker. */
  probes(kind: ProbeKind): void {
    this.sql(`INSERT INTO outbox (id, queue, job_name, payload, dispatched_at)
      SELECT gen_random_uuid(), 'email', 'ops-alert', jsonb_build_object('v', 1, 'data', jsonb_build_object(
        'kind', 'error.unexpected', 'category', 'ops', 'suppressed', 0, 'summary', false,
        'at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'detail', jsonb_build_object('probe', '${kind}-' || i))), ${kind === "lost" ? "now()" : "NULL"}
      FROM generate_series(1, ${String(PROBES[kind])}) i;`);
  }
  readonly snapshotSql = (() => {
    const probes = (kind: ProbeKind) =>
      `(SELECT count(*) FROM public.outbox WHERE payload #>> '{data,detail,probe}' LIKE '${kind}-%')`;
    return `SELECT json_build_object(
      'ticks', (SELECT count(*) FROM rehearsal.ticks), 'lastTick', (SELECT max(at) FROM rehearsal.ticks),
      'done', ${probes("done")}, 'lost', ${probes("lost")}, 'late', ${probes("late")},
      'users', (SELECT count(*) FROM public.users), 'memberships', (SELECT count(*) FROM public.memberships),
      'ids', md5((SELECT coalesce(string_agg(id::text, ',' ORDER BY id), '') FROM public.users)
                 || (SELECT coalesce(string_agg(id::text, ',' ORDER BY id), '') FROM public.memberships)))`;
  })();
  startTicks(): void {
    this.sql("CREATE SCHEMA rehearsal; CREATE TABLE rehearsal.ticks (at timestamptz PRIMARY KEY DEFAULT clock_timestamp());"); // prettier-ignore
    this.root(
      `cat > /root/ticks.sql && systemd-run -q --unit moz-rehearsal-ticks sh -c "docker exec -i -u postgres ${PG} psql -X -q -d moz < /root/ticks.sql"`,
      "INSERT INTO rehearsal.ticks DEFAULT VALUES \\watch 1\n",
    );
  }
  async mailed(kinds: ProbeKind[], ms: number): Promise<void> {
    let problems: string[] = [];
    await until(`the ${kinds.join(" and ")} probe mails`, async () => {
      problems = probeProblems(tallyProbes(await this.mails()), kinds);
      return problems.length === 0;
    }, ms).catch((e: unknown) => {
      throw new Error(`${(e as Error).message}: ${problems.slice(0, 5).join(", ")} (${String(problems.length)} in all)`); // prettier-ignore
    }); // prettier-ignore
  }

  smoke(): void {
    const pages = [
      ["/api/health/live", 200, ""],
      ["/api/health/ready", 200, ""],
      ["/api/health/worker", 200, ""],
      ["/", 200, "Moz Rewards</title>"],
      ["/sign-in", 200, "<title>Sign in · Moz Rewards</title>"],
      ["/staff/sign-in", 200, "<title>Staff sign in · Moz Rewards</title>"],
      ["/market", 200, "Moz Rewards</title>"],
    ];
    const code = `const bad=[];for(const [p,s,t] of ${JSON.stringify(pages)}){const r=await fetch("http://127.0.0.1:3000"+p,{redirect:"manual"});const b=await r.text();if(r.status!==s||!b.includes(t))bad.push(p+" "+r.status)}console.log(bad.length?bad.join(", "):"ok")`; // prettier-ignore
    for (const web of ["web-1", "web-2"]) {
      const got = this.root(`docker exec -i moz-${ENV}-${web}-1 node --input-type=module -`, code).trim(); // prettier-ignore
      if (got !== "ok") throw new Error(`smoke on ${web}: ${got}`);
    }
    const integrity = this.root(`docker exec moz-${ENV}-worker-1 node cli/integrity-check.mjs 2>&1 | tail -n 3`); // prettier-ignore
    say(`smoke: ${String(pages.length)} pages on both replicas; integrity: ${integrity.trim().split("\n").at(-1) ?? ""}`); // prettier-ignore
  }

  replay(since: Date): string {
    const cli = (extra: string) =>
      this.root(`docker exec moz-${ENV}-worker-1 node cli/relay.mjs --replay-since ${since.toISOString()} --force ${extra} 2>&1 | grep '^relay:'`).trim(); // prettier-ignore
    say(cli("--dry-run"));
    const done = cli("");
    say(done);
    return done;
  }
}

async function buildHost(r: Rehearsal, prefix: string, rto: boolean): Promise<void> {
  await r.phase(`${prefix}: create the machine`, rto, () => {
    r.createVm();
  });
  say(await r.phase(`${prefix}: harden.sh`, rto, () => r.harden()));
  await r.phase(`${prefix}: app image build (GitHub's runner on a real host)`, rto, () => r.buildImage(rto)); // prettier-ignore
  await r.phase(`${prefix}: Postgres image, app image load`, rto, () => {
    hostPostgresImage(r.ssh, "moz-infra");
    r.loadImage();
  });
  await r.phase(`${prefix}: isolation, init-env, env files`, rto, () => {
    r.isolate();
    r.initEnv();
  });
}

/** The host that will be lost: data before and after the point, backups running, then no power. */
async function oldHost(r: Rehearsal): Promise<{ point: Date; at: Snapshot; lostAt: Date }> {
  await buildHost(r, "old host", false);
  const again = r.root("bash /home/rehearsal/moz-infra/host/harden.sh").trim().split("\n").at(-1);
  if (again !== "harden: 0 changes") throw new Error(`a second harden.sh run was not clean: ${again ?? ""}`); // prettier-ignore
  await r.phase("old host: release", false, () => {
    r.release();
  });
  await r.phase("old host: base backup, WAL, encrypted dump", false, () => {
    r.backupsOn();
  });
  return r.phase("old host: writes before and after the point, power cut", false, async () => {
    r.startTicks();
    // On as on staging (a fresh seed has it off): /market in the new host's smoke check then proves a setting came back.
    r.sql("UPDATE feature_flags SET enabled = true WHERE key = 'marketplace'");
    r.probes("done");
    await r.mailed(["done"], 180_000);
    r.probes("lost");
    await sleep(3_000);
    const at = JSON.parse(r.sql(r.snapshotSql)) as Snapshot;
    const point = new Date(r.sql("SELECT now()"));
    say(`the chosen point: ${point.toISOString()}`);
    await sleep(3_000);
    r.probes("late");
    await r.mailed(["late"], 180_000);
    // Past the point's own segment, then stop at no particular moment of the archive cycle.
    await sleep(75_000 + Math.floor(Math.random() * 60_000));
    const lostAt = new Date();
    run("limactl", ["stop", "--force", VM]);
    say(`power cut at ${lostAt.toISOString()}`);
    r.deleteVm();
    return { point, at, lostAt };
  });
}

async function rehearse(r: Rehearsal): Promise<string[]> {
  const generated = r.args.source === "generated";
  const problems: string[] = [];
  r.prepareFiles();
  const source = generated
    ? r.makeBackupKey()
    : restoreSource(
        readFileSync(path.join(ROOT, "infra", "host", "moz-backup"), "utf8"),
        ENV,
        process.env,
      );
  if (!generated) {
    // Read once: each restore below imports it into its own throwaway GNUPGHOME.
    r.keyFile = path.join(r.tmp, "secret.asc");
    writeFileSync(r.keyFile, readFileSync(r.args.keyFile === "-" ? 0 : (r.args.keyFile ?? "")), { mode: 0o600 }); // prettier-ignore
  }
  await r.startStandIns();
  const old = generated ? await oldHost(r) : undefined;
  const point = old?.point ?? r.args.target ?? new Date();

  const log = (line: string) => {
    say(`  ${line}`);
  };
  const common = { env: ENV, keyFile: r.keyFile, ...source, repoRoot: ROOT, log } as const;
  await buildHost(r, "new host", true);
  const restored = await r.phase(
    "new host: base backup + WAL to the point",
    true,
    () =>
    restoreHost(r.ssh, { ...common, target: point, infra: "moz-infra", readySeconds: 1800, ...(old ? { testQuery: { db: "moz", sql: r.snapshotSql } } : {}) }), // prettier-ignore
  );
  for (const line of restored.checks) say(`  ${line}`);
  if (!restored.ok) throw new Error(`the restore failed: ${restored.error ?? ""}`);
  if (old)
    problems.push(
      ...restoreProblems(old.at, JSON.parse(restored.testOutput ?? "{}") as Snapshot, point),
    );
  await r.phase("new host: release (bootstrap, migrations, web, worker, edge)", true, () => {
    r.release();
  });
  await r.phase("new host: outbox replay", true, () => {
    r.replay(new Date(point.getTime() - REPLAY_MARGIN_MS));
  });
  await r.phase("new host: smoke", true, async () => {
    await until("the worker's first heartbeat", () => {
      try {
        r.smoke();
        return true;
      } catch (e) {
        if (!/health\/worker/.test((e as Error).message)) throw e;
        return false;
      }
    }, 180_000, 10_000); // prettier-ignore
  });

  if (old) {
    await r.phase("proof: replayed again, still one mail each", false, async () => {
      await r.mailed(["done", "lost", "late"], 300_000);
      r.replay(new Date(point.getTime() - REPLAY_MARGIN_MS));
      await sleep(15_000);
      problems.push(...probeProblems(tallyProbes(await r.mails()), ["done", "lost", "late"]));
      const rows = JSON.parse(r.sql(r.snapshotSql)) as Snapshot;
      // Waiting on purpose is not lost: a marketing push made in quiet hours is parked until 08:00 UK time.
      const unfinished = (parked: boolean) =>
        r.sql(`SELECT coalesce(string_agg(queue || '/' || job_name || CASE WHEN failed_at IS NULL THEN '' ELSE ' (failed)' END, ', '), 'none')
          FROM outbox WHERE completed_at IS NULL AND created_at < now() - interval '1 minute' AND coalesce(deferred_until > now(), false) = ${String(parked)}`); // prettier-ignore
      const open = unfinished(false);
      say(`outbox: ${String(rows.done)} done, ${String(rows.lost)} lost-and-replayed, ${String(rows.late)} from after the point; still open: ${open}; parked until later on purpose: ${unfinished(true)}`); // prettier-ignore
      if (rows.late !== 0 || open !== "none") problems.push(`outbox: ${String(rows.late)} late rows; still open: ${open}`); // prettier-ignore
    });
  }
  await r.phase("proof: the encrypted dump restores on the new host", false, async () => {
    const image = hostPostgresImage(r.ssh, "moz-infra");
    const dump = await withHostDocker(r.ssh, () => verifyBackup({ ...common, image, maxAgeHours: 26, readySeconds: 600 })); // prettier-ignore
    say(`  ${dump.checks.at(-1) ?? ""}`);
    if (!dump.ok) problems.push(`the dump: ${dump.error ?? ""}`);
  });
  await r.phase("proof: the newest archived commit (RPO)", false, async () => {
    const image = hostPostgresImage(r.ssh, "moz-infra");
    const lostAt = old?.lostAt ?? new Date();
    const last = await withHostDocker(
      r.ssh,
      () =>
      verifyPitr({ ...common, image, target: "latest", readySeconds: 1800, ...(old ? { testQuery: { db: "moz", sql: r.snapshotSql } } : {}) }), // prettier-ignore
    );
    if (!last.ok) throw new Error(`replay to the end of the archive: ${last.error ?? ""}`);
    const newest = old
      ? (JSON.parse(last.testOutput ?? "{}") as Snapshot).lastTick
      : last.stoppedAt;
    r.rpo = lostAt.getTime() - new Date(newest ?? 0).getTime();
    say(`newest commit in the archive: ${newest ?? "none"}; the host was lost at ${lostAt.toISOString()}`); // prettier-ignore
  });
  if (old) {
    await r.phase("proof: backups on again on the new host", false, () => {
      r.backupsOn();
      const state = r.sql("SELECT pg_switch_wal(); SELECT pg_sleep(20); SELECT archived_count > 0 AND coalesce(last_failed_time < last_archived_time, true) FROM pg_stat_archiver"); // prettier-ignore
      if (!state.endsWith("t")) problems.push("WAL archiving did not restart cleanly");
    });
  }
  const dropped = r.root("iptables -t mangle -nvxL MOZ-REHEARSAL | awk '/DROP/ { n += $1 } END { print n + 0 }'").trim(); // prettier-ignore
  say(`packets the isolation dropped: ${dropped}`);
  return problems;
}

async function main(): Promise<number> {
  let args: RehearsalArgs;
  try {
    args = parseRehearsalArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`rehearsal: ${(e as Error).message}`);
    return 64;
  }
  if (run("limactl", ["list", "--quiet"]).split("\n").includes(VM)) {
    console.error(`rehearsal: a ${VM} machine is already there (limactl delete --force ${VM})`);
    return 1;
  }
  const sha = args.sha ?? run("git", ["-C", ROOT, "rev-parse", "HEAD"]).trim();
  const r = new Rehearsal(args, sha);
  const cleanup = () => {
    if (!args.keep) {
      r.deleteVm();
      r.stopStandIns();
    }
    quiet("gpgconf", ["--homedir", gpgPath(path.join(r.tmp, "gnupg")), "--kill", "all"]);
    if (args.keep) say(`kept: the VM ${VM}, ${MINIO}, ${MAILPIT} and ${r.tmp} (throwaway secrets)`);
    else rmSync(r.tmp, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      cleanup();
      process.exit(130);
    });
  say(`rehearsal ${randomUUID().slice(0, 8)}: ${args.source} data, commit ${sha}, ${process.arch}`);
  try {
    const problems = await rehearse(r);
    const { lines, ok } = report(r.phases, r.rpo);
    for (const p of problems) lines.push(`PROBLEM ${p}`);
    lines.push(`rehearsal: ${ok && problems.length === 0 ? "PASS" : "FAIL"} (${args.source} data)`);
    writeFileSync(path.join(OUT, `report-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`), `${lines.join("\n")}\n`); // prettier-ignore
    for (const line of lines) process.stdout.write(`${line}\n`);
    return ok && problems.length === 0 ? 0 : 1;
  } catch (e) {
    for (const line of report(r.phases, r.rpo).lines) process.stdout.write(`${line}\n`);
    console.error(`rehearsal: FAIL: ${(e as Error).message}`);
    return 1;
  } finally {
    cleanup();
  }
}

if (isDirectRun(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(`rehearsal: ${(e as Error).message}`);
      process.exit(1);
    },
  );
}
