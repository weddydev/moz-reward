import { describe, expect, it } from "vitest";
import {
  checkDemoSignIn,
  checkUrl,
  REQUEST_TIMEOUT_MS,
  recordedRun,
  resultLine,
  type Send,
} from "./demo-signin-check";

const CRED = { email: "owner@example.test", password: "correct horse battery" };

const json = (status: number, body: unknown, cookies: string[] = []): Response => {
  const headers = new Headers({ "content-type": "application/json" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(JSON.stringify(body), { status, headers });
};

/** What staging must answer: a challenge with only the two-factor cookie, then 401 for enrolment. */
const CHALLENGE_COOKIES = [
  "__Secure-moz.session_token=; Max-Age=0; Path=/; HttpOnly; Secure",
  "__Secure-moz.two_factor=abc.def; Max-Age=600; Path=/; HttpOnly; Secure",
];

function fake(answers: Record<string, () => Response | Promise<Response>>) {
  const calls: { path: string; body: unknown; cookie: string | undefined }[] = [];
  const send: Send = async (path, body, cookie) => {
    calls.push({ path, body, cookie });
    const answer = answers[path];
    if (!answer) throw new Error(`unexpected ${path}`);
    return answer();
  };
  return { send, calls };
}

const good = {
  "/sign-in/email": () => json(200, { twoFactorRedirect: true }, CHALLENGE_COOKIES),
  "/two-factor/enable": () => json(401, { message: "Unauthorized" }),
};

describe("[P0-15] demo sign-in check on staging (C-38)", () => {
  it("[P0-15] passes when the password alone gives the challenge without a session and enrolment answers 401", async () => {
    const { send, calls } = fake(good);
    const results = await checkDemoSignIn(send, CRED);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(calls.map((c) => c.path)).toEqual(["/sign-in/email", "/two-factor/enable"]);
    // Enrolment is tried with exactly what the challenge handed out: the two-factor cookie, no session.
    expect(calls[1]?.cookie).toBe("__Secure-moz.two_factor=abc.def");
    expect(calls[1]?.body).toEqual({ password: CRED.password });
  });

  it("[P0-15] fails when the password alone signs in (a session cookie with a value)", async () => {
    const { send } = fake({
      ...good,
      "/sign-in/email": () =>
        json(200, { token: "t" }, ["__Secure-moz.session_token=live; Max-Age=3600; Path=/"]),
    });
    const [challenge] = await checkDemoSignIn(send, CRED);
    expect(challenge?.ok).toBe(false);
    expect(challenge?.detail).toBe("status 200, no two-step redirect, session cookie set");
  });

  it("[P0-15] fails when sign-in is refused (wrong password, rate limit) and still tries enrolment without a cookie", async () => {
    const { send, calls } = fake({ ...good, "/sign-in/email": () => json(401, {}) });
    const results = await checkDemoSignIn(send, CRED);
    expect(results.map((r) => [r.ok, r.detail])).toEqual([
      [false, "status 401, no two-step redirect"],
      [true, "status 401"],
    ]);
    expect(calls[1]?.cookie).toBe("");
  });

  it("[P0-15] fails when enrolment does not answer 401", async () => {
    const { send } = fake({ ...good, "/two-factor/enable": () => json(200, { totpURI: "x" }) });
    const [, enrol] = await checkDemoSignIn(send, CRED);
    expect(enrol).toMatchObject({ ok: false, detail: "status 200" });
  });

  it("[P0-15] a network error fails the step with the error's name only, and a non-JSON body is not a redirect", async () => {
    const { send } = fake({
      "/sign-in/email": () => new Response("<html>bad gateway</html>", { status: 502 }),
      "/two-factor/enable": () => {
        throw new TypeError("fetch failed");
      },
    });
    const results = await checkDemoSignIn(send, CRED);
    expect(results.map((r) => [r.ok, r.detail])).toEqual([
      [false, "status 502, no two-step redirect"],
      [false, "request failed (TypeError)"],
    ]);
  });

  it("[P0-15] never puts the password, the email or a cookie value into a result", async () => {
    const { send } = fake({
      "/sign-in/email": () =>
        json(200, { echo: CRED.password }, [`__Secure-moz.session_token=${CRED.email}; Path=/`]),
      "/two-factor/enable": () => {
        throw new Error(`boom ${CRED.password}`);
      },
    });
    const text = JSON.stringify(await checkDemoSignIn(send, CRED));
    expect(text).not.toContain(CRED.password);
    expect(text).not.toContain(CRED.email);
  });

  it("[P5-12] times each request, and a new replica's slow first sign-in is not a failed check", async () => {
    const { send } = fake({
      ...good,
      "/sign-in/email": async () => {
        await new Promise((r) => setTimeout(r, 60));
        return good["/sign-in/email"]();
      },
    });
    const [challenge, enrol] = await checkDemoSignIn(send, CRED);
    expect(challenge?.ms).toBeGreaterThanOrEqual(50);
    expect(enrol?.ms).toBeLessThan(challenge?.ms ?? 0);
    expect(resultLine({ step: "s", ok: true, detail: "status 200", ms: 8_449 })).toBe("demo sign-in check: s: ok (status 200, 8.4 s)"); // prettier-ignore
    expect(resultLine({ step: "s", ok: false, detail: "status 401", ms: 20 })).toBe("demo sign-in check: s: FAILED (status 401, 0.0 s)"); // prettier-ignore
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it.each([
    ["http://web-1:3000", true],
    ["http://web-2:3000", true],
    ["http://localhost:3000", true],
    ["http://127.0.0.1:3100", true],
    ["https://staging.mozrewards.com", false],
    ["http://web-3:3000", false],
    ["http://web-1:3000/api", false],
    ["http://web-1", false],
    ["http://evil.example:3000", false],
    ["", false],
  ])("[P0-15] --url %s is accepted: %s (internal targets only)", (url, ok) => {
    expect(checkUrl(url)).toBe(ok);
  });
});

describe("[W6] the demo sign-in check's result is recorded for the health monitor", () => {
  const recorder = () => {
    const rows: { ok: boolean; ms: number }[] = [];
    return {
      rows,
      record: (r: { ok: boolean; ms: number }) => {
        rows.push(r);
        return Promise.resolve();
      },
    };
  };

  it("[W6] a pass and a failed step are recorded as such, with a duration and nothing else", async () => {
    for (const ok of [true, false]) {
      const r = recorder();
      expect(await recordedRun(() => Promise.resolve(ok), r.record)).toBe(ok);
      expect(r.rows).toEqual([{ ok, ms: expect.any(Number) as number }]);
    }
  });

  it("[W6] a run that throws is recorded as failed, and its error still reaches the caller", async () => {
    const r = recorder();
    await expect(
      recordedRun(() => Promise.reject(new Error("no demo owner account")), r.record),
    ).rejects.toThrow("no demo owner account");
    expect(r.rows).toEqual([{ ok: false, ms: expect.any(Number) as number }]);
  });

  it("[W6] a write that fails or hangs never changes the result; only the error's name is printed", async () => {
    const lines: string[] = [];
    const opts = { write: (line: string) => lines.push(line), timeoutMs: 20 };
    const broken = () => Promise.reject(new TypeError("postgres://user:secret@host"));
    const hangs = () => new Promise<void>(() => undefined);
    expect(await recordedRun(() => Promise.resolve(true), broken, opts)).toBe(true);
    expect(await recordedRun(() => Promise.resolve(false), broken, opts)).toBe(false);
    expect(await recordedRun(() => Promise.resolve(true), hangs, opts)).toBe(true);
    await expect(
      recordedRun(() => Promise.reject(new Error("no demo owner account")), broken, opts),
    ).rejects.toThrow("no demo owner account");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("demo sign-in check: result not recorded (TypeError)");
    expect(lines.join()).not.toContain("secret");
  });
});
