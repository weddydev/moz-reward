import "server-only";
import { normalisePostcode } from "@/lib/postcode";
import { cached } from "@/server/cache";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { readBody } from "@/server/security/body";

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
    latitude?: unknown;
    longitude?: unknown;
    admin_district?: unknown;
  };
};

/** Real answers are 1–3 KB; anything past this is not an answer (the lookup says "unavailable"). */
export const POSTCODE_BODY_MAX_BYTES = 64 * 1024;

/** The answer's `result`, read under the cap. Throws when it is too large or isn't JSON. */
async function readResult(res: Response): Promise<PostcodesIoBody["result"]> {
  const body = await readBody(res, POSTCODE_BODY_MAX_BYTES);
  return (JSON.parse(body.toString("utf8")) as PostcodesIoBody).result;
}

/**
 * postcodes.io (free, no key, Open Government Licence data): `GET /postcodes/<postcode>` → 200 with the centre,
 * 404 when the postcode doesn't exist. A postcode with no grid reference (lat/lng null) counts as not found: the
 * owner drops the pin by hand. Anything else (timeout, 5xx, a body we can't read or over the cap) throws:
 * "unavailable". The postcode returned is the one asked for (already normalised), never the provider's text: callers
 * store it.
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
      const r = await readResult(res);
      const { latitude: lat, longitude: lng } = r ?? {};
      if (typeof lat !== "number" || typeof lng !== "number") return null;
      return {
        postcode,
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
    // v2: answers cached under v1 may hold the provider's own postcode text.
    const result = await cached(`postcode:v2:${postcode}`, POSTCODE_CACHE_TTL_SEC, () =>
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

// ── Postcode districts (outward codes): P4-01 listing areas ────────────────────────────────────────────────

/** A postcode district's centre (never a person's location: a listing's area is a whole district). */
export type OutcodeCentre = { lat: number; lng: number };

export type OutcodeLookup =
  { kind: "found"; centre: OutcodeCentre } | { kind: "not_found" } | { kind: "unavailable" };

export interface OutcodeProvider {
  /** The district's centre, or null when it doesn't exist. Throws when the provider can't answer. */
  lookupOutcode(district: string): Promise<OutcodeCentre | null>;
}

/** Test fake: the demo districts; "ZZ1" stands for postcodes.io being down. */
export const OUTCODE_UNAVAILABLE_FIXTURE = "ZZ1";

const OUTCODE_FIXTURES: Record<string, OutcodeCentre> = {
  NW1: { lat: 51.5352, lng: -0.1427 },
  E14: { lat: 51.505, lng: -0.0201 },
  LE1: { lat: 52.6331, lng: -1.1307 },
  LS1: { lat: 53.7965, lng: -1.5478 },
  M1: { lat: 53.48, lng: -2.237 },
  SW1A: { lat: 51.5014, lng: -0.1419 },
};

export const fixtureOutcodeProvider: OutcodeProvider = {
  async lookupOutcode(district) {
    if (district === OUTCODE_UNAVAILABLE_FIXTURE)
      throw new Error("fixture: outcode provider unavailable");
    return OUTCODE_FIXTURES[district] ?? null;
  },
};

const OUTCODES_IO = "https://api.postcodes.io/outcodes/";

/** `GET /outcodes/<district>`: 200 with the district's centre, 404 when it doesn't exist (same rules as above). */
export function createPostcodesIoOutcodeProvider(
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): OutcodeProvider {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? POSTCODE_TIMEOUT_MS;
  return {
    async lookupOutcode(district) {
      const res = await doFetch(`${OUTCODES_IO}${encodeURIComponent(district)}`, {
        headers: { Accept: "application/json", "User-Agent": "moz-rewards-postcode-lookup" },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`postcodes.io responded ${String(res.status)}`);
      const r = await readResult(res);
      const { latitude: lat, longitude: lng } = r ?? {};
      return typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null;
    },
  };
}

let realOutcodes: OutcodeProvider | undefined;

function resolveOutcodeProvider(): OutcodeProvider {
  if (env().APP_ENV === "test") return fixtureOutcodeProvider;
  realOutcodes ??= createPostcodesIoOutcodeProvider();
  return realOutcodes;
}

/** An outward code, upper-case (`NW1`, `SW1A`): the only shape ever sent to the provider. */
const DISTRICT = /^[A-Z]{1,2}\d[A-Z\d]?$/;

/**
 * A seller's listing district (P4-01 plan §4): its centre for near me. The district is shown on the public listing,
 * so its answer is cached a day by district alone (a failure never is). A buyer's near-me district never comes here
 * (step E's private lookup: no cache, no log).
 */
export async function lookupOutcode(
  district: string,
  provider: OutcodeProvider = resolveOutcodeProvider(),
): Promise<OutcodeLookup> {
  if (!DISTRICT.test(district)) return { kind: "not_found" };
  try {
    const centre = await cached(`outcode:v1:${district}`, POSTCODE_CACHE_TTL_SEC, () =>
      provider.lookupOutcode(district),
    );
    return centre ? { kind: "found", centre } : { kind: "not_found" };
  } catch (err) {
    log().warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "outcode lookup unavailable",
    );
    return { kind: "unavailable" };
  }
}

/**
 * A buyer's near-me district (P4-01 step E, plan §9 MUST 5): the same provider and 3 s timeout as `lookupOutcode`,
 * but the district says where the buyer is, so it is **never cached or logged** (not even in the error) and only a
 * well-formed outward code is ever sent (URL-encoded by the provider).
 */
export async function lookupOutcodePrivately(
  district: string,
  provider: OutcodeProvider = resolveOutcodeProvider(),
): Promise<OutcodeLookup> {
  if (!DISTRICT.test(district)) return { kind: "not_found" };
  try {
    const centre = await provider.lookupOutcode(district);
    return centre ? { kind: "found", centre } : { kind: "not_found" };
  } catch (err) {
    log().warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "near me: outcode lookup unavailable",
    );
    return { kind: "unavailable" };
  }
}
