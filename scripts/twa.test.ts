import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { parseConfig } from "./deploy-env.mjs";
import {
  assetLinksProblem,
  DATA_EXTRACTION_RULES,
  type TwaEnv,
  withOwnHostOnly,
  withPrivateData,
  withWebViewFallback,
} from "./twa";
import manifest from "../src/app/manifest";
import { DELETE_ACCOUNT_PATH, PRIVACY_PATH } from "../src/lib/age";
import { androidPackageFor } from "../src/lib/android-app";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");
const git = (...args: string[]): string =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout;
const ENVS = ["staging", "production"] as const;
const settings = (appEnv: TwaEnv): ReadonlyMap<string, string> =>
  parseConfig(read(`infra/deploy/${appEnv}.env`));
const UPLOAD = Array.from({ length: 32 }, () => "AB").join(":");

describe("[P5-04] Android project", () => {
  it.each(ENVS)(
    "[P5-04] %s: package, address, colours, icons and fallback are the app's own",
    (appEnv) => {
      const twa = JSON.parse(read(`twa/${appEnv}/twa-manifest.json`)) as Record<string, unknown>;
      const web = manifest();
      const pearl = web.background_color?.toUpperCase();
      expect(twa).toMatchObject({
        packageId: androidPackageFor(appEnv),
        host: settings(appEnv).get("APP_HOST"),
        startUrl: web.start_url,
        display: web.display,
        themeColor: pearl,
        themeColorDark: pearl,
        navigationColor: pearl,
        navigationColorDark: pearl,
        backgroundColor: pearl,
        iconUrl: "repo:public/icons/icon-512.png",
        maskableIconUrl: "repo:public/icons/maskable-512.png",
        // Declares POST_NOTIFICATIONS; Android asks when the site does, after the pre-prompt (P5-02).
        enableNotifications: true,
        fallbackType: "customtabs",
        // Android 9 (DESIGN §11).
        minSdkVersion: 28,
        signingKey: { path: "../../moz-rewards-upload.keystore", alias: "upload" },
      });
      // Nothing the app doesn't need: location, for one, is asked by the browser, never by the Android app.
      expect(twa.features).toEqual({});
    },
  );

  it("[P5-13] every package that builds the app is locked: exact version, npm's registry, a sha512 hash", () => {
    const wanted = JSON.parse(read("twa/tools/package.json")) as {
      dependencies: Record<string, string>;
    };
    const lock = JSON.parse(read("twa/tools/package-lock.json")) as {
      packages: Record<
        string,
        { version?: string; resolved?: string; integrity?: string; dependencies?: object }
      >;
    };
    expect(lock.packages[""]?.dependencies).toEqual(wanted.dependencies);
    for (const version of Object.values(wanted.dependencies))
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const rest = Object.entries(lock.packages).filter(([name]) => name !== "");
    expect(rest.length).toBeGreaterThan(100);
    const loose = rest.filter(
      ([, p]) =>
        !p.version ||
        !p.resolved?.startsWith("https://registry.npmjs.org/") ||
        !p.integrity?.startsWith("sha512-"),
    );
    expect(loose.map(([name]) => name)).toEqual([]);
  });

  it("[P5-04] adds the WebView after Custom Tabs, and stops if Bubblewrap's launcher has changed", () => {
    const launcher = `public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    void rest() {}
}`;
    const out = withWebViewFallback(launcher);
    expect(out).toContain("TwaLauncher.CCT_FALLBACK_STRATEGY");
    expect(out).toContain("TwaLauncher.WEBVIEW_FALLBACK_STRATEGY");
    expect(out).toContain("void rest() {}");
    expect(() => withWebViewFallback("public class Other {}")).toThrow(/exactly one/);
  });

  it.each(ENVS)(
    "[P5-14] %s: the app opens only its own https address, whatever another app hands it",
    (appEnv) => {
      const twa = JSON.parse(read(`twa/${appEnv}/twa-manifest.json`)) as {
        host: string;
        startUrl: string;
      };
      const launcher = `    protected Uri getLaunchingUrl() {
        Uri uri = super.getLaunchingUrl();
        return uri;
    }`;
      const out = withOwnHostOnly(launcher, twa);
      // Read again from its text: a hand-made Uri object can answer our host and still open another address.
      expect(out).toContain("Uri uri = Uri.parse(super.getLaunchingUrl().toString());");
      // The whole authority, not the host: a port or "user@" in front is not our address either.
      expect(out).toContain(
        `if (!"https".equalsIgnoreCase(uri.getScheme()) || !"${twa.host}".equalsIgnoreCase(uri.getAuthority()))`,
      );
      expect(out).toContain(`uri = Uri.parse("https://${twa.host}/wallet");`);
      expect(out).not.toMatch(/startsWith|endsWith|contains\(/);
      expect(out.indexOf("return uri;")).toBeGreaterThan(out.indexOf("getAuthority"));
      expect(() => withOwnHostOnly("return uri;", twa)).toThrow(/exactly one/);
      for (const host of ["", "staging.mozrewards.com/x", 'a"b.com', "evil@mozrewards.com"])
        expect(() => withOwnHostOnly(launcher, { ...twa, host })).toThrow(/address/);
      expect(() => withOwnHostOnly(launcher, { ...twa, startUrl: '"; x' })).toThrow(/address/);
    },
  );

  it("[P5-14] the app's data goes neither to a cloud backup nor to a new phone by cable", () => {
    const out =
      withPrivateData(`<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>
<application android:allowBackup="true">`);
    expect(out).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    for (const part of ["cloud-backup", "device-transfer"]) {
      const inside = DATA_EXTRACTION_RULES.split(`<${part}>`)[1]?.split(`</${part}>`)[0] ?? "";
      const domains = [...inside.matchAll(/<exclude domain="(\w+)" path="\."\/>/g)].map(
        (m) => m[1],
      );
      expect(domains).toEqual([
        "root",
        "file",
        "database",
        "sharedpref",
        "external",
        "device_root",
        "device_file",
        "device_database",
        "device_sharedpref",
      ]);
    }
    expect(DATA_EXTRACTION_RULES).not.toContain("<include");
  });

  it("[P5-04] the app's data is never backed up to a cloud account; the WebView may use the network", () => {
    const xml = `<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>
<application android:allowBackup="true">`;
    const out = withPrivateData(xml);
    expect(out).toContain('android:allowBackup="false"');
    expect(out).toContain("android.permission.INTERNET");
    expect(() => withPrivateData("<application>")).toThrow(/exactly one/);
  });

  it("[P5-04] the release check names what is wrong with the live asset links", () => {
    const live = (pkg: string, print: string) => [
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: [print] },
      },
    ];
    const good = live("com.mozrewards.app", UPLOAD);
    expect(assetLinksProblem(good, "production", UPLOAD.toLowerCase())).toBeNull();
    expect(assetLinksProblem(good, "production", UPLOAD.replace("AB", "AC"))).toMatch(
      /certificate/,
    );
    expect(assetLinksProblem(good, "staging", UPLOAD)).toMatch(/com\.mozrewards\.app\.staging/);
    expect(assetLinksProblem([], "production", UPLOAD)).toMatch(/doesn't name/);
    expect(assetLinksProblem({}, "production", UPLOAD)).toMatch(/not a list/);
    expect(assetLinksProblem(good, "production", "AB:CD")).toMatch(/SHA-256/);
  });

  it("[P5-04] no signing key is tracked, and one put anywhere in the repository is ignored", () => {
    const keys = /\.(?:keystore|jks|p12|pfx)$/i;
    expect(
      git("ls-files")
        .split("\n")
        .filter((file) => keys.test(file)),
    ).toEqual([]);
    for (const file of [
      "twa/moz-rewards-upload.keystore",
      "twa/x.jks",
      "upload.jks",
      "a/b.keystore",
    ])
      expect(git("check-ignore", file).trim()).toBe(file);
  });
});

describe("[P5-04] Play listing", () => {
  const listing = JSON.parse(read("twa/listing/listing.json")) as Record<string, string>;

  it("[P5-04] graphics have Play's sizes; the icon is under 1 MB", async () => {
    for (const [file, width, height] of [
      ["icon-512.png", 512, 512],
      ["feature-graphic.png", 1024, 500],
    ] as const) {
      const data = readFileSync(path.join(root, "twa/listing", file));
      expect(await sharp(data).metadata()).toMatchObject({ format: "png", width, height });
      expect(data.length).toBeLessThanOrEqual(1024 * 1024);
    }
  });

  it("[P5-04] 4 to 8 phone screenshots, 1080 × 1920, no transparency, under 8 MB", async () => {
    const dir = path.join(root, "twa/listing/screenshots");
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThanOrEqual(4);
    expect(files.length).toBeLessThanOrEqual(8);
    for (const file of files) {
      const data = readFileSync(path.join(dir, file));
      expect(await sharp(data).metadata()).toMatchObject({
        format: "png",
        width: 1080,
        height: 1920,
        hasAlpha: false,
      });
      expect(data.length).toBeLessThan(8 * 1024 * 1024);
    }
  });

  it("[P5-04] texts fit Play's limits and the addresses are the production app's own pages", () => {
    const full = read("twa/listing/full-description.txt");
    expect(listing.title?.length).toBeLessThanOrEqual(30);
    expect(listing.shortDescription?.length).toBeLessThanOrEqual(80);
    expect(full.length).toBeLessThanOrEqual(4000);
    const origin = settings("production").get("APP_URL") ?? "";
    expect(listing.privacyPolicyUrl).toBe(`${origin}${PRIVACY_PATH}`);
    expect(listing.accountDeletionUrl).toBe(`${origin}${DELETE_ACCOUNT_PATH}`);
    expect(full).toContain(new URL(`${origin}${DELETE_ACCOUNT_PATH}`).href.replace("https://", ""));
    // Off in production until its legal pages are signed off: not promised in the listing.
    expect(full).not.toMatch(/\bmarket(?:place)?\b/i);
  });

  it("[P5-04] data safety: every ROPA row cited exists, and every customer and shop row is covered", () => {
    const rows = (md: string): string[] =>
      [...md.matchAll(/^\| (\d+a?) \|/gm)].map((m) => m[1] ?? "");
    const ropa = read("docs/compliance/ROPA.md");
    const customer = rows(
      ropa.slice(ropa.indexOf("## Customers"), ropa.indexOf("## Shops, staff")),
    );
    // Shop owners and staff use the same app: applications, plans, staff accounts, recovery (rows 27–33).
    const shop = rows(ropa.slice(ropa.indexOf("## Shops, staff"))).filter(
      (row) => Number.parseInt(row, 10) <= 33,
    );
    const table = read("twa/listing/data-safety.md")
      .split("\n")
      .filter((l) => l.startsWith("| "));
    const cited = table.flatMap((line) => {
      const last = line.split("|").at(-2) ?? "";
      const named =
        /ROPA ([\d, a]+)/.exec(last)?.[1] ?? (/^[\d, a]+$/.test(last.trim()) ? last : "");
      return named.match(/\d+a?/g) ?? [];
    });
    expect(customer.length).toBeGreaterThan(20);
    expect(new Set(rows(ropa))).toEqual(new Set([...rows(ropa), ...cited]));
    expect(shop).toEqual(["27", "28", "29", "30", "31", "32", "33"]);
    expect([...customer, ...shop].filter((row) => !cited.includes(row))).toEqual([]);
    // A typed postcode goes to a third party (COMPLIANCE §2.3), so this can't say "shared: No".
    expect(table.find((l) => l.includes("| Approximate location |"))).toContain("postcodes.io");
  });
});
