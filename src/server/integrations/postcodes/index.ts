import "server-only";
import { normalisePostcode } from "@/lib/postcode";
import { cached } from "@/server/cache";
import { env } from "@/server/env";
import { log } from "@/server/log";

export type PostcodeResult = { postcode: string; lat: number; lng: number; district: string };

/** What a lookup tells the settings form: a pin to drop, no such postcode, or "place the pin yourself". */
export type PostcodeLookup =
  | { kind: "found"; result: PostcodeResult }
  | { kind: "not_found" }
  | { kind: "invalid" }
  | { kind: "unavailable" };

export interface PostcodeProvider {
  /** The postcode's centre, or null when it doesn't exist. Throws when the provider can't answer. */
  lookup(normalised: string): Promise<PostcodeResult | null>;
}

export { normalisePostcode };

/** Fixture data for the demo shops' areas (TESTING §6 demo seed). */
const FIXTURES: Record<string, Omit<PostcodeResult, "postcode">> = {
  "NW1 7JR": { lat: 51.5413, lng: -0.1466, district: "Camden" },
  "LE1 5WW": { lat: 52.6349, lng: -1.1316, district: "Leicester" },
  "M1 1AE": { lat: 53.4794, lng: -2.2453, district: "Manchester" },
  "SW1A 1AA": { lat: 51.501, lng: -0.1416, district: "Westminster" },
};

/** Test fake: the fixtures; "ZZ1 1ZZ" stands for postcodes.io being down (E2E of the manual pin). */
export const POSTCODE_UNAVAILABLE_FIXTURE = "ZZ1 1ZZ";

export const fixtureProvider: PostcodeProvider = {
  async lookup(postcode) {
    if (postcode === POSTCODE_UNAVAILABLE_FIXTURE) throw new Error("fixture: provider unavailable");
    const hit = FIXTURES[postcode];
    return hit ? { postcode, ...hit } : null;
  },
};

const POSTCODES_IO = "https://api.postcodes.io/postcodes/";
/** PRODUCT/P2-05 edge case: postcodes.io down or slow → give up within 3 s; the manual pin still works. */
export const POSTCODE_TIMEOUT_MS = 3_000;

type PostcodesIoBody = {
  result?: {
    postcode?: unknown;
    latitude?: unknown;
    longitude?: unknown;
    admin_district?: unknown;
  };
};

/**
 * postcodes.io (free, no key, Open Government Licence data): `GET /postcodes/<postcode>` → 200 with the centre,
 * 404 when the postcode doesn't exist. A postcode with no grid reference (lat/lng null) counts as not found: the
 * owner drops the pin by hand. Anything else (timeout, 5xx, a body we can't read) throws: "unavailable".
 */
export function createPostcodesIoProvider(
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): PostcodeProvider {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? POSTCODE_TIMEOUT_MS;
  return {
    async lookup(postcode) {
      const res = await doFetch(`${POSTCODES_IO}${encodeURIComponent(postcode)}`, {
        headers: { Accept: "application/json", "User-Agent": "moz-rewards-postcode-lookup" },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`postcodes.io responded ${String(res.status)}`);
      const r = ((await res.json()) as PostcodesIoBody).result;
      const { latitude: lat, longitude: lng } = r ?? {};
      if (typeof lat !== "number" || typeof lng !== "number") return null;
      return {
        postcode: typeof r?.postcode === "string" ? r.postcode : postcode,
        lat,
        lng,
        district: typeof r?.admin_district === "string" ? r.admin_district : "",
      };
    },
  };
}

/** Answers are cached a day (postcodes barely change); a provider failure is never cached. */
export const POSTCODE_CACHE_TTL_SEC = 24 * 60 * 60;

let real: PostcodeProvider | undefined;

function resolveProvider(): PostcodeProvider {
  if (env().APP_ENV === "test") return fixtureProvider;
  real ??= createPostcodesIoProvider();
  return real;
}

export async function lookupPostcode(
  input: string,
  provider: PostcodeProvider = resolveProvider(),
): Promise<PostcodeLookup> {
  const postcode = normalisePostcode(input);
  if (!postcode) return { kind: "invalid" };
  try {
    const result = await cached(`postcode:v1:${postcode}`, POSTCODE_CACHE_TTL_SEC, () =>
      provider.lookup(postcode),
    );
    return result ? { kind: "found", result } : { kind: "not_found" };
  } catch (err) {
    log().warn({ err, postcode }, "postcode lookup unavailable; the owner places the pin by hand");
    return { kind: "unavailable" };
  }
}

/**
 * A customer's "near me" postcode (P3-05, PRODUCT §8): the same provider and 3 s timeout, but the postcode is their
 * location, so it is **never cached or logged** (not even in the error).
 */
export async function lookupPostcodePrivately(
  input: string,
  provider: PostcodeProvider = resolveProvider(),
): Promise<PostcodeLookup> {
  const postcode = normalisePostcode(input);
  if (!postcode) return { kind: "invalid" };
  try {
    const result = await provider.lookup(postcode);
    return result ? { kind: "found", result } : { kind: "not_found" };
  } catch (err) {
    log().warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "near me: postcode lookup unavailable",
    );
    return { kind: "unavailable" };
  }
}
