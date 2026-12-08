import { spawnSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Agent, createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RequestOptions, WebPushError } from "web-push";
import { generateVapidKeys } from "@/lib/vapid-keys";
import {
  PUSH_DEADLINE_MS,
  PUSH_TIMEOUT_MS,
  pushAgent,
  pushTlsSessions,
  VAPID_JWT_TTL_S,
  webPushTransport,
} from "./index";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";

/**
 * P3-07 (security design MUST 3): every `web-push` option is set explicitly, and the push service's answer is reduced
 * to a status (a 30x is a failure; the endpoint never leaves the transport).
 */
const vapid = generateVapidKeys();
const keys = () => ({ subject: "https://moz.test", ...vapid });
const browser = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
};
// The library checks the JWT expiry against the real clock (≤ 24 h ahead), so the test clock is the real one.
const now = new Date();
const opts = { ttl: 3_600, urgency: "low" as const, topic: "a".repeat(32) };

describe("[P3-07] web-push options inventory (MUST 3)", () => {
  it("sets timeout, TTL, urgency, topic, aes128gcm, our own VAPID header (12 h expiry), a dedicated agent, no proxy", async () => {
    const calls: Array<{ options: Record<string, unknown>; payload: string }> = [];
    const transport = webPushTransport({
      keys,
      now: () => now,
      send: async (_sub, payload, options) => {
        calls.push({ options: options, payload });
        return { statusCode: 201 };
      },
    });
    expect(await transport.send(browser(), '{"id":"x"}', opts)).toEqual({
      kind: "ok",
      status: 201,
    });
    const [call] = calls;
    expect(Object.keys(call?.options ?? {}).sort()).toEqual(
      [
        "agent",
        "contentEncoding",
        "headers",
        "timeout",
        "topic",
        "TTL",
        "urgency",
        "vapidDetails",
      ].sort(),
    );
    expect(call?.options).toMatchObject({
      TTL: 3_600,
      urgency: "low",
      topic: opts.topic,
      contentEncoding: "aes128gcm",
      timeout: PUSH_TIMEOUT_MS,
      vapidDetails: null,
    });
    expect(call?.options.agent).toBeInstanceOf(Agent);
    expect((call?.options.agent as Agent).options).toMatchObject({
      keepAlive: false,
      maxSockets: 1,
    });
    expect(call?.options).not.toHaveProperty("proxy");
    // VAPID JWT: audience = the push service's origin, expiry exactly 12 h ahead.
    const auth = String((call?.options.headers as Record<string, string>).Authorization);
    const jwt = /^vapid t=([^,]+), k=(.+)$/.exec(auth);
    expect(jwt?.[2]).toBe(vapid.publicKey);
    const claims = JSON.parse(
      Buffer.from(jwt?.[1]?.split(".")[1] ?? "", "base64url").toString(),
    ) as { aud: string; exp: number; sub: string };
    expect(claims).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: Math.floor(now.getTime() / 1000) + VAPID_JWT_TTL_S,
      sub: "https://moz.test",
    });
  });

  it("the real library accepts the options as they are (no unknown option, encrypts the body)", async () => {
    const { generateRequestDetails } = await import("web-push");
    const seen: unknown[] = [];
    const transport = webPushTransport({
      keys,
      now: () => now,
      send: async (sub, payload, options) => {
        // The same gap in @types/web-push as the transport's `librarySend` (`vapidDetails: null`).
        seen.push(generateRequestDetails(sub, payload, options as unknown as RequestOptions));
        return { statusCode: 201 };
      },
    });
    await transport.send(browser(), '{"id":"x"}', opts);
    expect(seen[0]).toMatchObject({
      method: "POST",
      headers: {
        TTL: 3_600,
        Urgency: "low",
        Topic: opts.topic,
        "Content-Encoding": "aes128gcm",
      },
      timeout: PUSH_TIMEOUT_MS,
    });
    expect(seen[0]).not.toHaveProperty("proxy");
  });

  it("a 30x is a status (never followed), a push error keeps only status and Retry-After, a socket error is network", async () => {
    const failing = (err: Error) =>
      webPushTransport({
        keys,
        now: () => now,
        send: () => Promise.reject(err),
      });
    const b = browser();
    expect(
      await failing(
        new WebPushError("moved", 301, { location: "https://evil.example" }, "", b.endpoint),
      ).send(b, "{}", opts),
    ).toEqual({ kind: "status", status: 301, retryAfter: null });
    const limited = await failing(
      new WebPushError("slow down", 429, { "retry-after": "30" }, "", b.endpoint),
    ).send(b, "{}", opts);
    expect(limited).toEqual({ kind: "status", status: 429, retryAfter: "30" });
    expect(JSON.stringify(limited)).not.toContain(b.endpoint);
    expect(await failing(new Error("Socket timeout")).send(b, "{}", opts)).toEqual({
      kind: "network",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a push service that never answers: network within the overall deadline, its request torn down (review #3)", async () => {
    // Only timers are faked: the library checks the JWT expiry against the real clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let agent: Agent | null = null;
    const transport = webPushTransport({
      keys,
      now: () => now,
      send: (_sub, _payload, options) => {
        agent = (options as { agent: Agent }).agent;
        return new Promise(() => undefined);
      },
    });
    const outcome = transport.send(browser(), "{}", opts);
    expect(agent).toBeInstanceOf(Agent);
    const destroy = vi.spyOn(agent as unknown as Agent, "destroy");
    await vi.advanceTimersByTimeAsync(PUSH_DEADLINE_MS - 1);
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toEqual({ kind: "network" });
    expect(destroy).toHaveBeenCalledOnce();
    // Well inside the dispatcher's 2-minute lease, so no second attempt can claim the delivery meanwhile.
    expect(PUSH_DEADLINE_MS).toBeLessThanOrEqual(15_000);
  });

  it("an answer before the deadline clears the timer (no stray teardown)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const transport = webPushTransport({
      keys,
      now: () => now,
      send: async () => ({ statusCode: 201 }),
    });
    expect(await transport.send(browser(), "{}", opts)).toEqual({ kind: "ok", status: 201 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("[P3-14] reuses one VAPID header per push origin until half its life is gone (no ECDSA signature per send)", async () => {
    const seen: string[] = [];
    let clock = now.getTime();
    const transport = webPushTransport({
      keys,
      now: () => new Date(clock),
      send: async (_sub, _payload, options) => {
        seen.push(String((options.headers as Record<string, string>).Authorization));
        return { statusCode: 201 };
      },
    });
    const other = {
      ...browser(),
      endpoint: "https://updates.push.services.mozilla.com/wpush/v2/x",
    };
    await transport.send(browser(), "{}", opts);
    clock += 3_600_000; // 1 h later: same header
    await transport.send(browser(), "{}", opts);
    await transport.send(other, "{}", opts); // another push service: its own audience
    clock += 5 * 3_600_000 + 1_000; // past half of the 12 h life: a fresh one
    await transport.send(browser(), "{}", opts);
    const aud = (h: string) =>
      (
        JSON.parse(Buffer.from(h.split("t=")[1]?.split(".")[1] ?? "", "base64url").toString()) as {
          aud: string;
        }
      ).aud;
    expect(seen[1]).toBe(seen[0]);
    expect(aud(seen[2] ?? "")).toBe("https://updates.push.services.mozilla.com");
    expect(seen[3]).not.toBe(seen[0]);
    expect(aud(seen[3] ?? "")).toBe("https://fcm.googleapis.com");
  });
});

describe("[P3-14] TLS sessions shared per push origin (P3-C close L6)", () => {
  /** A throwaway self-signed certificate for 127.0.0.1 (openssl), never committed. */
  function selfSigned(): { key: string; cert: string } {
    const dir = mkdtempSync(join(tmpdir(), "push-tls-"));
    try {
      const run = spawnSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-nodes",
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=DNS:localhost",
          "-keyout",
          join(dir, "key.pem"),
          "-out",
          join(dir, "cert.pem"),
        ],
        { stdio: "ignore" },
      );
      if (run.status !== 0) throw new Error("openssl couldn't make the test certificate");
      return {
        key: readFileSync(join(dir, "key.pem"), "utf8"),
        cert: readFileSync(join(dir, "cert.pem"), "utf8"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("each send keeps its own agent (the deadline still tears down only its request), yet the second send to an origin resumes the first's TLS session", async () => {
    const { key, cert } = selfSigned();
    const server = createServer({ key, cert }, (_req, res) => {
      res.writeHead(201).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const sessions = pushTlsSessions();
    const reused: boolean[] = [];
    const agents: Agent[] = [];
    const post = (): Promise<void> =>
      new Promise((resolve, reject) => {
        const agent = pushAgent(sessions);
        agents.push(agent);
        const req = request(
          { host: "127.0.0.1", port, servername: "localhost", ca: cert, method: "POST", agent },
          (res) => {
            reused.push((res.socket as TLSSocket).isSessionReused());
            res.resume();
            res.on("end", resolve);
          },
        );
        req.on("error", reject);
        req.end();
      });
    try {
      await post();
      await post();
      expect(reused).toEqual([false, true]);
      expect(agents[0]).not.toBe(agents[1]);
      // SECURITY §7/§14: the TLS floor is set explicitly, never left to Node's default (P3-14 security review L3).
      expect(agents[0]?.options).toMatchObject({
        keepAlive: false,
        maxSockets: 1,
        minVersion: "TLSv1.2",
      });
    } finally {
      for (const a of agents) a.destroy();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    }
  });

  it("the session store is bounded (push services are a handful of origins; the cap is a backstop)", () => {
    const sessions = pushTlsSessions();
    for (let i = 0; i < 40; i++)
      sessions.remember(`h${String(i)}:443:h${String(i)}`, Buffer.from([i]));
    expect(sessions.size).toBeLessThanOrEqual(32);
  });
});
