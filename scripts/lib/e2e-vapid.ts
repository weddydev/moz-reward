import { createHash } from "node:crypto";
import { generateVapidKeys } from "../../src/lib/vapid-keys";

type Pair = { publicKey: string; privateKey: string };

const KEYS = ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"] as const;
/** The local/test subject `.env.example` uses (refused outside local/test by the env schema). */
const LOCAL_SUBJECT = "mailto:hello@example.co.uk";

let processPair: Pair | undefined;
/** One pair per process: the build and the server of one run inline and sign with the same key. */
const oncePerProcess = (): Pair => (processPair ??= generateVapidKeys());

/**
 * KI-218: an `.env.local` made before P3-07 has no VAPID keys, so a local E2E build inlines no browser key and every
 * push spec sees push as unsupported (CI's fresh `setup:env` has a pair). When all three keys are absent (or empty),
 * the E2E runner gives the build, the server and Playwright a throwaway pair that lives only in those processes' env:
 * never printed, never written to a file. `marker` goes into the build fingerprint, so a build is reused only when its
 * inlined key comes from the same kind of source: "ephemeral", "configured:<hash of the public key>" or "none" (a
 * partial config, left to the env schema to report). A reused ephemeral build keeps an earlier run's public key; the
 * E2E specs stub the browser's PushManager and never send a real push, so only "a key is present" matters there.
 * A child run that inherits the pair (`E2E_VAPID=ephemeral` passed down with it) keeps it.
 * `env` is the env the build or server will run with: a pair is made only for `APP_ENV=test` and the call throws
 * otherwise (P4-10 criterion 13: the throwaway pair never reaches another environment).
 * Callers merge in one order (P4-10 criterion 1): the runner's env, then `add`, then their own values.
 */
export function e2eVapid(
  env: Record<string, string | undefined>,
  generate: () => Pair = oncePerProcess,
): { add: Record<string, string>; marker: string } {
  const set = (k: string): boolean => (env[k] ?? "") !== "";
  if (KEYS.some(set)) {
    const browserKey = env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
    if (env.E2E_VAPID === "ephemeral") return { add: {}, marker: "ephemeral" };
    if (browserKey === "") return { add: {}, marker: "none" };
    const hash = createHash("sha256").update(browserKey).digest("hex").slice(0, 16);
    return { add: {}, marker: `configured:${hash}` };
  }
  if (env.APP_ENV !== "test")
    throw new Error(
      `e2eVapid: a throwaway VAPID pair is only for APP_ENV=test builds and servers (got ${env.APP_ENV ?? "unset"})`,
    );
  const pair = generate();
  return {
    add: {
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: pair.publicKey,
      VAPID_PUBLIC_KEY: pair.publicKey,
      VAPID_PRIVATE_KEY: pair.privateKey,
      ...(set("VAPID_SUBJECT") ? {} : { VAPID_SUBJECT: LOCAL_SUBJECT }),
      E2E_VAPID: "ephemeral",
    },
    marker: "ephemeral",
  };
}
