/**
 * The Android app (P5-04, twa/README.md): a Trusted Web Activity built with Bubblewrap.
 *
 *   pnpm tsx scripts/twa.ts generate <staging|production>   the Android project in twa/build/<env> (git-ignored)
 *   pnpm tsx scripts/twa.ts check <staging|production> <SHA-256 fingerprint>
 *       is the live site ready for an app signed with this certificate? Run before every release: with a wrong or
 *       missing fingerprint the app opens with the browser's address bar.
 *
 * Generating needs neither Java nor the Android SDK; building and signing do (README). Bubblewrap is installed in
 * twa/.tools from the lockfile in twa/tools, outside the app's dependencies and without install scripts.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { type AssetLink, androidPackageFor, parseFingerprints } from "../src/lib/android-app";
import { isDirectRun } from "../src/lib/is-direct-run";

export type TwaEnv = "staging" | "production";
const root = path.resolve(import.meta.dirname, "..");
const twa = (...parts: string[]): string => path.join(root, "twa", ...parts);

/** Replaces text that must be there exactly once: a new Bubblewrap that words it differently stops the build. */
function replaceOnce(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2)
    throw new Error(`twa: expected exactly one "${from}" in Bubblewrap's project`);
  return text.replace(from, () => to);
}

/**
 * PRODUCT §18 fallback order. Bubblewrap offers Custom Tabs or WebView, not one after the other: with Custom Tabs, a
 * phone with no browser at all only gets a message. The browser the helper picked, else any Custom Tabs browser, else
 * the WebView.
 */
const FALLBACK_JAVA = `public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    @Override
    protected com.google.androidbrowserhelper.trusted.TwaLauncher.FallbackStrategy getFallbackStrategy() {
        return (context, twaBuilder, providerPackage, completionCallback) -> {
            String browser = providerPackage != null ? providerPackage
                    : androidx.browser.customtabs.CustomTabsClient.getPackageName(context, null);
            com.google.androidbrowserhelper.trusted.TwaLauncher.FallbackStrategy next = browser != null
                    ? com.google.androidbrowserhelper.trusted.TwaLauncher.CCT_FALLBACK_STRATEGY
                    : com.google.androidbrowserhelper.trusted.TwaLauncher.WEBVIEW_FALLBACK_STRATEGY;
            next.launch(context, twaBuilder, browser, completionCallback);
        };
    }
`;

export const withWebViewFallback = (launcher: string): string =>
  replaceOnce(
    launcher,
    `public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {
`,
    FALLBACK_JAVA,
  );

/**
 * Any app on the phone can start ours with an address of its choice, and the WebView would show it with no address
 * bar. Everything but our own https address opens the start page instead. The address is read again from its text (a
 * hand-made Uri can answer our host and still open another), and the whole authority is compared, so "user@" or a
 * port doesn't pass.
 */
export function withOwnHostOnly(
  launcher: string,
  { host, startUrl }: { host: string; startUrl: string },
): string {
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || !/^\/[\w/?=&.-]*$/.test(startUrl))
    throw new Error(`twa: not an address of ours: ${host}${startUrl}`);
  return replaceOnce(
    launcher,
    "Uri uri = super.getLaunchingUrl();",
    `Uri uri = Uri.parse(super.getLaunchingUrl().toString());
        if (!"https".equalsIgnoreCase(uri.getScheme()) || !"${host}".equalsIgnoreCase(uri.getAuthority()))
            uri = Uri.parse("https://${host}${startUrl}");`,
  );
}

const NOTHING_LEAVES = [
  "root",
  "file",
  "database",
  "sharedpref",
  "external",
  "device_root",
  "device_file",
  "device_database",
  "device_sharedpref",
]
  .map((domain) => `        <exclude domain="${domain}" path="."/>\n`)
  .join("");

/** Since Android 12 `allowBackup="false"` alone still lets the data be copied to a new phone. */
export const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
${NOTHING_LEAVES}    </cloud-backup>
    <device-transfer>
${NOTHING_LEAVES}    </device-transfer>
</data-extraction-rules>
`;

/** The WebView needs INTERNET; a copy of the app's data (cloud or new phone) would hold its session cookie. */
export const withPrivateData = (androidManifest: string): string =>
  replaceOnce(
    replaceOnce(
      androidManifest,
      'android:allowBackup="true"',
      'android:allowBackup="false"\n        android:dataExtractionRules="@xml/data_extraction_rules"',
    ),
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>',
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>\n    <uses-permission android:name="android.permission.INTERNET"/>',
  );

/** Why the live file doesn't vouch for an app signed with `fingerprint`; null when it does. */
export function assetLinksProblem(
  body: unknown,
  appEnv: TwaEnv,
  fingerprint: string,
): string | null {
  const wanted = parseFingerprints(fingerprint);
  if (wanted?.length !== 1) return "give one SHA-256 certificate fingerprint (32 hex pairs)";
  if (!Array.isArray(body)) return "assetlinks.json is not a list";
  const ours = (body as AssetLink[]).filter(
    (link) =>
      link.relation.includes("delegate_permission/common.handle_all_urls") &&
      link.target.package_name === androidPackageFor(appEnv),
  );
  if (ours.length === 0) return `assetlinks.json doesn't name ${androidPackageFor(appEnv)}`;
  return ours.some((link) => link.target.sha256_cert_fingerprints.includes(wanted[0] ?? ""))
    ? null
    : "assetlinks.json names the app but not this certificate";
}

/** The parts of @bubblewrap/core used here (it is not one of the app's dependencies, so it has no types here). */
type Bubblewrap = {
  TwaManifest: { fromFile: (file: string) => Promise<object> };
  TwaGenerator: new () => {
    createTwaProject: (dir: string, manifest: object, log: object) => Promise<void>;
  };
  ConsoleLog: new (tag: string) => object;
  fetchUtils: { fetch: (url: string) => Promise<Response> };
};

/** Installs exactly the packages of `twa/tools/package-lock.json` (checked against its hashes), once per lockfile. */
function bubblewrap(): Bubblewrap {
  const tools = twa(".tools");
  const lock = readFileSync(twa("tools", "package-lock.json"));
  const wanted = createHash("sha256").update(lock).digest("hex");
  // Written after a finished install only, so one that was cut off is done again.
  const stamp = path.join(tools, "installed.sha256");
  if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== wanted) {
    mkdirSync(tools, { recursive: true });
    rmSync(stamp, { force: true });
    writeFileSync(path.join(tools, "package.json"), readFileSync(twa("tools", "package.json")));
    writeFileSync(path.join(tools, "package-lock.json"), lock);
    const npm = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: tools,
      stdio: "inherit",
    });
    if (npm.status !== 0) throw new Error("twa: installing Bubblewrap failed");
    writeFileSync(stamp, wanted);
  }
  return createRequire(path.join(tools, "package.json"))("@bubblewrap/core") as Bubblewrap;
}

/** `repo:` files answer from this checkout, so a project never depends on what a live site serves that day. */
function repoFile(url: string): Promise<Response> {
  if (!/^repo:[\w/-]+\.png$/.test(url)) throw new Error(`twa: not a file of this repo: ${url}`);
  const body = new Uint8Array(readFileSync(path.join(root, url.slice("repo:".length))));
  return Promise.resolve(new Response(body, { headers: { "content-type": "image/png" } }));
}

async function generate(appEnv: TwaEnv): Promise<void> {
  const source = twa(appEnv, "twa-manifest.json");
  const out = twa("build", appEnv);
  const bw = bubblewrap();
  bw.fetchUtils.fetch = repoFile;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const manifest = await bw.TwaManifest.fromFile(source);
  await new bw.TwaGenerator().createTwaProject(out, manifest, new bw.ConsoleLog("twa"));

  const main = path.join(out, "app", "src", "main");
  const packageDir = androidPackageFor(appEnv).split(".");
  const address = JSON.parse(readFileSync(source, "utf8")) as { host: string; startUrl: string };
  const launcher = (java: string): string => withOwnHostOnly(withWebViewFallback(java), address);
  for (const [file, change] of [
    [path.join(main, "java", ...packageDir, "LauncherActivity.java"), launcher],
    [path.join(main, "AndroidManifest.xml"), withPrivateData],
  ] as const)
    writeFileSync(file, change(readFileSync(file, "utf8")));
  mkdirSync(path.join(main, "res", "xml"), { recursive: true });
  writeFileSync(path.join(main, "res", "xml", "data_extraction_rules.xml"), DATA_EXTRACTION_RULES);

  // `bubblewrap build` offers to regenerate (and so drop the changes above) unless this checksum matches.
  const json = readFileSync(source);
  writeFileSync(path.join(out, "twa-manifest.json"), json);
  writeFileSync(
    path.join(out, "manifest-checksum.txt"),
    createHash("sha1").update(json).digest("hex"),
  );
  process.stdout.write(`twa: ${path.relative(root, out)} generated (not built, not signed)\n`);
}

async function check(appEnv: TwaEnv, fingerprint: string): Promise<void> {
  const { host } = JSON.parse(readFileSync(twa(appEnv, "twa-manifest.json"), "utf8")) as {
    host: string;
  };
  const url = `https://${host}/.well-known/assetlinks.json`;
  const res = await fetch(url, { redirect: "error" });
  const problem = res.ok
    ? assetLinksProblem(await res.json(), appEnv, fingerprint)
    : `answered ${String(res.status)}`;
  if (problem) throw new Error(`twa: ${url}: ${problem}`);
  process.stdout.write(
    `twa: PASS ${url} vouches for ${androidPackageFor(appEnv)} with this certificate\n`,
  );
}

async function main(): Promise<void> {
  const [command, appEnv, fingerprint] = process.argv.slice(2);
  if (appEnv === "staging" || appEnv === "production") {
    if (command === "generate") return generate(appEnv);
    if (command === "check" && fingerprint) return check(appEnv, fingerprint);
  }
  throw new Error("usage: twa.ts generate <env> | check <env> <SHA-256 fingerprint>");
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "twa: failed");
    process.exitCode = 1;
  });
}
