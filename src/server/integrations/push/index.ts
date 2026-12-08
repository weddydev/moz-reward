import "server-only";
import { Agent, type RequestOptions as HttpsRequestOptions } from "node:https";
import { getVapidHeaders, type RequestOptions, sendNotification, WebPushError } from "web-push";
import { env } from "@/server/env";
import type { PushSendOutcome } from "@/server/notifications/push-status";
import { assertFakeAllowed, processState } from "../fake-support";
import type { Duplex } from "node:stream";

/**
 * Web Push transport (P3-07; security design MUSTs 3–5). The dispatcher (src/server/jobs/push-dispatch.ts)
 * decides who gets what; this only encrypts and posts one message and reports the push service's answer. It never
 * throws with the endpoint in hand and never logs it (MUST 5: the endpoint works like a bearer token).
 *
 * Every `web-push` option is set explicitly (SECURITY §14; inventory in DECISIONS 6 Dec "P3-07 step B"):
 * - `timeout` 10 s (socket idleness only), plus our own overall deadline of 15 s per send: a push service that drips
 *   bytes can't outlast it, so an attempt always settles well inside the dispatcher's 2-minute lease (no second send
 *   meanwhile); at the deadline the send's own agent is destroyed (its socket with it) and the answer is `network`;
 * - `TTL`, `urgency` and `topic` from the caller (TTL per class, topic = hashed notification id);
 * - `contentEncoding` aes128gcm (RFC 8291);
 * - VAPID: our own `Authorization` header from `getVapidHeaders` with an explicit 12 h JWT expiry (reused per push
 *   origin while more than 6 h of it is left), and `vapidDetails: null` so no global `setVapidDetails` can apply; no
 *   GCM key;
 * - a dedicated `https.Agent` per send (no keep-alive, so the deadline can tear down exactly that request) and no
 *   `proxy`, so no proxy or agent is picked up from the environment; the agents share TLS sessions per push origin
 *   (`pushAgent`: the next send resumes the handshake instead of a full one; certificate checks are unchanged, a
 *   failed resumption falls back to a full handshake);
 * - redirects are never followed (the library's `https.request` doesn't): a 30x is a failure (push-status.ts).
 */
export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushUrgency = "low" | "normal" | "high";
export type PushSendOptions = { ttl: number; urgency: PushUrgency; topic: string };

export interface PushTransport {
  send(target: PushTarget, body: string, options: PushSendOptions): Promise<PushSendOutcome>;
}

export const PUSH_TIMEOUT_MS = 10_000;
/** One send's overall limit (connect, write, answer): shorter than the dispatcher's lease (PUSH_LEASE_MS, 2 min). */
export const PUSH_DEADLINE_MS = 15_000;
export const VAPID_JWT_TTL_S = 12 * 3_600;

type VapidKeys = { subject: string; publicKey: string; privateKey: string };
/**
 * The options we pass, type-checked field by field. `vapidDetails: null` (so no global `setVapidDetails` can apply) is
 * what the library documents and checks (`!== undefined`), but @types/web-push leaves `null` out: the one cast sits in
 * `librarySend`, not on the options.
 */
type PushRequestOptions = Omit<RequestOptions, "vapidDetails"> & { vapidDetails: null };
type Sender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: PushRequestOptions,
) => Promise<{ statusCode: number }>;

const librarySend: Sender = (subscription, payload, options) =>
  sendNotification(subscription, payload, options as unknown as RequestOptions);

/** A cached VAPID header is reused while more than half its life is left (P3-C close L6: one signature per origin). */
const VAPID_REUSE_MS = (VAPID_JWT_TTL_S * 1000) / 2;
/** Endpoints are only on the push services' hosts (MUST 2), so a handful of origins; the cap is a backstop. */
const VAPID_CACHE_MAX = 32;

function header(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

/** TLS sessions per push origin (host:port:servername) shared by every send's own agent (P3-C close L6). */
export type PushTlsSessions = {
  get(key: string): Buffer | undefined;
  remember(key: string, session: Buffer): void;
  forget(key: string): void;
  readonly size: number;
};

/** Endpoints are only on the push services' hosts (MUST 2): a handful of origins; the cap is a backstop. */
const TLS_SESSIONS_MAX = 32;

export function pushTlsSessions(): PushTlsSessions {
  const store = new Map<string, Buffer>();
  return {
    get: (key) => store.get(key),
    remember(key, session) {
      if (!store.has(key) && store.size >= TLS_SESSIONS_MAX) store.clear();
      store.set(key, session);
    },
    forget: (key) => void store.delete(key),
    get size() {
      return store.size;
    },
  };
}

/**
 * One send's agent: no keep-alive and one socket (the deadline destroys exactly this request), with the TLS session
 * of the origin's last connection offered for resumption and the new one kept. Node's own per-agent session cache is
 * off (`maxCachedSessions: 0`): it would die with the agent.
 */
export function pushAgent(sessions: PushTlsSessions): Agent {
  return new (class extends Agent {
    override createConnection(
      options: HttpsRequestOptions,
      callback?: (err: Error | null, stream: Duplex) => void,
    ): Duplex | null | undefined {
      const key = `${String(options.host)}:${String(options.port)}:${options.servername ?? ""}`;
      const session = sessions.get(key);
      // `session` is a tls.connect option the https agent passes through.
      const opts: HttpsRequestOptions = session ? Object.assign({}, options, { session }) : options;
      const socket = super.createConnection(opts, callback);
      socket?.on("session", (s: Buffer) => {
        sessions.remember(key, s);
      });
      socket?.once("close", (hadError: boolean) => {
        if (hadError) sessions.forget(key);
      });
      return socket;
    }
    // SECURITY §7/§14: TLS 1.2+ set explicitly, so a NODE_OPTIONS flag can't lower it (P3-14 security review L3).
  })({ keepAlive: false, maxSockets: 1, maxCachedSessions: 0, minVersion: "TLSv1.2" });
}

/** The real transport. `send`, `now` and `keys` are injectable so a unit test can check every option. */
export function webPushTransport(
  deps: { send?: Sender; now?: () => Date; keys?: () => VapidKeys } = {},
): PushTransport {
  const post: Sender = deps.send ?? librarySend;
  const now = deps.now ?? (() => new Date());
  const keys =
    deps.keys ??
    (() => {
      const e = env();
      if (!e.VAPID_PRIVATE_KEY || !e.VAPID_PUBLIC_KEY || !e.VAPID_SUBJECT)
        throw new Error("Web Push is not configured (VAPID keys)");
      return {
        subject: e.VAPID_SUBJECT,
        publicKey: e.VAPID_PUBLIC_KEY,
        privateKey: e.VAPID_PRIVATE_KEY,
      };
    });
  const vapid = new Map<string, { authorization: string; expiresAtMs: number }>();
  const tlsSessions = pushTlsSessions();
  function vapidHeader(origin: string, k: VapidKeys, nowMs: number): string {
    const key = `${origin}|${k.subject}|${k.publicKey}`;
    const cached = vapid.get(key);
    if (cached && cached.expiresAtMs - nowMs > VAPID_REUSE_MS) return cached.authorization;
    const expiration = Math.floor(nowMs / 1000) + VAPID_JWT_TTL_S;
    const { Authorization } = getVapidHeaders(
      origin,
      k.subject,
      k.publicKey,
      k.privateKey,
      "aes128gcm",
      expiration,
    );
    if (vapid.size >= VAPID_CACHE_MAX) vapid.clear();
    vapid.set(key, { authorization: Authorization, expiresAtMs: expiration * 1000 });
    return Authorization;
  }
  return {
    async send(target, body, options) {
      const authorization = vapidHeader(new URL(target.endpoint).origin, keys(), now().getTime());
      const agent = pushAgent(tlsSessions);
      const requestOptions: PushRequestOptions = {
        headers: { Authorization: authorization },
        vapidDetails: null,
        TTL: options.ttl,
        urgency: options.urgency,
        topic: options.topic,
        contentEncoding: "aes128gcm",
        timeout: PUSH_TIMEOUT_MS,
        agent,
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<"deadline">((resolve) => {
        timer = setTimeout(() => {
          resolve("deadline");
        }, PUSH_DEADLINE_MS);
      });
      try {
        const res = await Promise.race([
          post(
            { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
            body,
            requestOptions,
          ),
          deadline,
        ]);
        if (res === "deadline") {
          agent.destroy(); // its one socket goes, so the late request can't complete
          return { kind: "network" };
        }
        return { kind: "ok", status: res.statusCode };
      } catch (err) {
        // WebPushError carries the endpoint: keep only the status and Retry-After.
        if (err instanceof WebPushError)
          return {
            kind: "status",
            status: err.statusCode,
            retryAfter: header((err.headers as Record<string, unknown>)["retry-after"]),
          };
        return { kind: "network" };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export type RecordedPush = {
  subscription: { endpoint: string };
  payload: unknown;
  options: PushSendOptions;
};

type FakeState = {
  recorded: RecordedPush[];
  respond: ((target: PushTarget) => PushSendOutcome | Promise<PushSendOutcome>) | null;
};
const fake = processState<FakeState>("push", () => ({ recorded: [], respond: null }));

/**
 * Fake push sink (TESTING §9): records each message (decoded) and answers 201, or what a test scripted, so tests can
 * assert on payloads via `/api/test/push` and drive every push-service status. local/test only.
 */
export const fakePushSink = {
  list: (): RecordedPush[] => structuredClone(fake.recorded),
  reset: (): void => {
    fake.recorded.length = 0;
    fake.respond = null;
  },
  /** Scripts the push service's answer per target (null: 201 for everyone). */
  respondWith: (fn: FakeState["respond"]): void => {
    fake.respond = fn;
  },
};

export const fakePushTransport: PushTransport = {
  async send(target, body, options) {
    const outcome = fake.respond ? await fake.respond(target) : null;
    fake.recorded.push(
      structuredClone({
        subscription: { endpoint: target.endpoint },
        payload: JSON.parse(body) as unknown,
        options,
      }),
    );
    return outcome ?? { kind: "ok", status: 201 };
  },
};

let realTransport: PushTransport | null = null;

/**
 * local/test: the fake; everywhere else the real transport (the worker's boot requires the VAPID keys there), one per
 * process so its VAPID headers are reused across sends.
 */
export function pushTransport(): PushTransport {
  const appEnv = env().APP_ENV;
  if (appEnv === "local" || appEnv === "test") {
    assertFakeAllowed("Push");
    return fakePushTransport;
  }
  realTransport ??= webPushTransport();
  return realTransport;
}
