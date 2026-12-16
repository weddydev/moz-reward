type AppEnv = "local" | "test" | "staging" | "production";

/**
 * The Android app's package names (P5-04): the one place they are written. Google Play ties an app to its package name
 * for ever, so they change only before the first upload. Staging has its own, so both apps fit on one phone and a
 * staging build can never open production full screen.
 */
export const ANDROID_PACKAGES = {
  production: "com.mozrewards.app",
  staging: "com.mozrewards.app.staging",
} as const;

/** The app that may open this environment full screen; local and test answer as staging. */
export const androidPackageFor = (appEnv: AppEnv): string =>
  appEnv === "production" ? ANDROID_PACKAGES.production : ANDROID_PACKAGES.staging;

/**
 * The referrer Chrome gives the first page our own app opens. Exactly our packages: a link opened from any other Android
 * app (a sign-in email in Gmail) carries an `android-app://` referrer too. `install-prepaint.ts` also runs its source in
 * the <head> script, so it must stay a plain ES5 pattern.
 */
export const OUR_APP_REFERRER = /^android-app:\/\/com\.mozrewards\.app(?:\.staging)?(?:\/|$)/;

/** A certificate's SHA-256 fingerprint as `keytool` and Play print it: 32 upper-case hex pairs with colons. */
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * `ANDROID_CERT_FINGERPRINTS`: comma-separated SHA-256 fingerprints (the upload key and Play's app-signing key), in
 * either letter case. Null when any entry isn't one. Not secret: the same values are published in `assetlinks.json`.
 */
export function parseFingerprints(raw: string | undefined): string[] | null {
  const list = (raw ?? "")
    .split(",")
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  return list.every((item) => FINGERPRINT.test(item)) ? [...new Set(list)] : null;
}

export type AssetLink = {
  relation: string[];
  target: { namespace: "android_app"; package_name: string; sha256_cert_fingerprints: string[] };
};

/**
 * Digital Asset Links: which Android app may open this site without browser UI. With no fingerprint configured the list
 * is empty, which is a valid file that trusts no app (it opens with the address bar).
 */
export function assetLinks(appEnv: AppEnv, fingerprints: readonly string[]): AssetLink[] {
  if (fingerprints.length === 0) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: androidPackageFor(appEnv),
        sha256_cert_fingerprints: [...fingerprints],
      },
    },
  ];
}
