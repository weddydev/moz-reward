import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as route from "@/app/api/auth/[...all]/route";
import { getAuth } from "@/server/auth/auth";
import { ALLOWED_AUTH_ROUTES, BLOCKED_AUTH_ROUTES, reviewGaps } from "@/server/auth/routes";
import { testOwnerDb as db } from "@/server/db/client";
import { sessions, users } from "@/server/db/schema";
import { markSessionMfaVerified } from "@/server/testing/factories";
import { TEST_PASSWORD, cookieHeaderFrom, createPasswordUser } from "../fixtures/auth";
import { chunkedBody } from "../support/chunked-body";

type Endpoint = { path?: string; options?: { metadata?: { SERVER_ONLY?: boolean } } };
const ORIGIN = "http://localhost:3000";

/** HTTP paths the installed Better Auth mounts (server-only endpoints have no path). */
const mountedPaths = (): string[] =>
  Object.values(getAuth().api as unknown as Record<string, Endpoint>)
    .filter((e) => e.path && !e.options?.metadata?.SERVER_ONLY)
    .map((e) => e.path ?? "");

const call = (method: "GET" | "POST", path: string, init: RequestInit = {}) =>
  route[method](new Request(`${ORIGIN}/api/auth${path}`, { method, ...init }));

describe("[P0-19] Better Auth surface matches the reviewed allowlist", () => {
  it("every endpoint the installed library mounts is reviewed (an upgrade adding one fails here)", () => {
    expect(reviewGaps(mountedPaths())).toEqual({ unreviewed: [], stale: [] });
  });

  it("every blocked endpoint answers 404 over HTTP, for GET and POST", async () => {
    for (const { path } of BLOCKED_AUTH_ROUTES) {
      const concrete = path.replace(/:[a-z]+/g, "x1");
      for (const method of ["GET", "POST"] as const) {
        const res = await call(method, concrete, {
          headers: { origin: ORIGIN, "content-type": "application/json" },
          ...(method === "POST" ? { body: "{}" } : {}),
        });
        expect(res.status, `${method} ${concrete}`).toBe(404);
      }
    }
  });

  it("allowed endpoints still reach Better Auth (signed-out session read)", async () => {
    expect(ALLOWED_AUTH_ROUTES.length).toBeGreaterThan(0);
    const res = await call("GET", "/get-session");
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });
});

describe("[P0-19] /update-user accepts only a bounded display name", () => {
  async function signedIn() {
    const user = await createPasswordUser();
    const res = await getAuth().api.signInEmail({
      body: { email: user.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    // Staff-like password users need an MFA-verified session for account changes (privileged gate):
    // mark it as a real TOTP sign-in would.
    const [session] = await db().select().from(sessions).where(eq(sessions.userId, user.id));
    await markSessionMfaVerified(session?.token ?? "");
    const headers = cookieHeaderFrom(res);
    headers.set("content-type", "application/json");
    return { user, headers };
  }

  it("refuses an over-long name, other fields, and an empty name; the row is unchanged", async () => {
    const { user, headers } = await signedIn();
    for (const body of [
      { name: "x".repeat(81) },
      { name: "   " },
      { name: "Ok", image: "https://evil.example/x.png" },
      { email: "takeover@example.com" },
    ]) {
      const res = await call("POST", "/update-user", { headers, body: JSON.stringify(body) });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const [row] = await db().select().from(users).where(eq(users.id, user.id));
    expect(row?.name).toBe(user.name);
    expect(row?.image ?? null).toBeNull();
  });

  it("changes the name when it is the only field and within 80 characters", async () => {
    const { user, headers } = await signedIn();
    const res = await call("POST", "/update-user", {
      headers,
      body: JSON.stringify({ name: "  Priya Patel  " }),
    });
    expect(res.status).toBe(200);
    const [row] = await db().select().from(users).where(eq(users.id, user.id));
    expect(row?.name.trim()).toBe("Priya Patel");
  });
});

describe("[P5-14] /api/auth/* reads a POST body only up to the route's own cap (C-231)", () => {
  const CAP = 64 * 1024;
  const JSON_POST = { origin: ORIGIN, "content-type": "application/json" };
  /** A valid sign-in with a long extra field: only its size can refuse it. */
  const prefix = '{"email":"cap@test.moz.invalid","password":"not-the-password","x":"';
  const send = (body: ReturnType<typeof chunkedBody>, headers: Record<string, string>) =>
    call("POST", "/sign-in/email", { headers: { ...JSON_POST, ...headers }, ...body.init });

  async function expectTooLarge(res: Response): Promise<void> {
    expect(res.status).toBe(413);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      message: "That's too much to send in one go. Please shorten it and try again.",
    });
  }

  it.each([
    ["a plain request", {}],
    ["a prefetch request", { "next-router-prefetch": "1", purpose: "prefetch" }],
  ])("%s over the cap: 413, and reading stops at the cap", async (_name, extra) => {
    const declared = chunkedBody(1024 * 1024, { prefix });
    await expectTooLarge(await send(declared, { ...extra, "content-length": "1048576" }));
    expect(declared.sent()).toBe(0);

    for (const headers of [{}, { "content-length": "10" }]) {
      const chunked = chunkedBody(1024 * 1024, { prefix });
      await expectTooLarge(await send(chunked, { ...extra, ...headers }));
      expect(chunked.sent()).toBe(CAP + 1024);
      expect(chunked.cancelled()).toBe(true);
    }
  });

  it("a path that isn't served answers 404 without reading the body", async () => {
    const body = chunkedBody(1024 * 1024);
    const res = await call("POST", "/not-a-route", { headers: JSON_POST, ...body.init });
    expect(res.status).toBe(404);
    expect(body.sent()).toBe(0);
  });

  it("sign-out as our client sends it (JSON `{}`) ends the session; an empty JSON body is refused", async () => {
    const user = await createPasswordUser();
    const signedIn = await call("POST", "/sign-in/email", {
      headers: JSON_POST,
      body: JSON.stringify({ email: user.email, password: TEST_PASSWORD }),
    });
    expect(signedIn.status).toBe(200);
    const mine = () => db().select().from(sessions).where(eq(sessions.userId, user.id));
    const headers = cookieHeaderFrom(signedIn);
    headers.set("content-type", "application/json");
    const empty = await call("POST", "/sign-out", { headers, body: "" });
    expect(empty.status).toBe(400);
    expect(empty.headers.getSetCookie()).toEqual([]);
    expect(await mine()).toHaveLength(1);
    const out = await call("POST", "/sign-out", { headers, body: "{}" });
    expect(out.status).toBe(200);
    expect(await mine()).toHaveLength(0);
  });

  it.each([
    ["a form", { "content-type": "application/x-www-form-urlencoded" }],
    ["plain text", { "content-type": "text/plain" }],
    ["no content type", {}],
  ])(
    "an empty POST is still held to the library's content types: %s → 415, no cookie set",
    async (_name, type) => {
      // Bytes, not "": a string body would add a content type of its own.
      const declared = { body: new Uint8Array() };
      for (const init of [declared, chunkedBody(0).init]) {
        const res = await call("POST", "/sign-out", {
          headers: { origin: "https://evil.example", ...type },
          ...init,
        });
        expect(res.status).toBe(415);
        expect(res.headers.getSetCookie()).toEqual([]);
      }
    },
  );

  it("the largest passkey registration a browser can send is far below the cap and reaches the library", async () => {
    // Attestation "none", the longest credential id WebAuthn allows (1,023 bytes) and an RSA-4096 key.
    const b64url = (bytes: number) => Buffer.alloc(bytes, 1).toString("base64url");
    const id = b64url(1023);
    const authData = 37 + 16 + 2 + 1023 + 540;
    const body = JSON.stringify({
      name: "x".repeat(100),
      response: {
        id,
        rawId: id,
        type: "public-key",
        authenticatorAttachment: "cross-platform",
        clientExtensionResults: { credProps: { rk: true } },
        response: {
          clientDataJSON: b64url(512),
          attestationObject: b64url(authData + 64),
          authenticatorData: b64url(authData),
          publicKey: b64url(550),
          publicKeyAlgorithm: -257,
          transports: ["usb", "nfc", "ble", "hybrid", "internal"],
        },
      },
    });
    expect(body.length).toBeLessThan(9 * 1024);
    const res = await call("POST", "/passkey/verify-registration", { headers: JSON_POST, body });
    expect([400, 401, 403]).toContain(res.status); // refused for having no session, not for its size
  });
});
