// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { initBrowserSentry } from "@/lib/sentry-browser";
import { scrubEvent } from "@/lib/sentry-scrub";
import { MAX_TEXT, parseBrowserEvent } from "./browser-event";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("[P5-14] what the installed Sentry SDK really sends passes the allowlist (an upgrade can't silence it)", async () => {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", (url: unknown, init?: { body?: string | Uint8Array }) => {
    const body = init?.body ?? "";
    if (String(url).includes("/api/monitoring"))
      bodies.push(typeof body === "string" ? body : new TextDecoder().decode(body));
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  initBrowserSentry();
  document.body.innerHTML = '<button aria-label="Unblock Jane">x</button>';
  document.querySelector("button")?.click();
  await window.fetch("/api/x", { method: "POST" });
  history.pushState({}, "", "/wallet");
  const error = new Error("boom", { cause: new TypeError("inner") });
  window.onerror?.("boom", "http://localhost/app.js", 1, 2, error);
  await vi.waitFor(() => {
    expect(bodies).toHaveLength(1);
  });
  expect(bodies[0]).not.toContain("Jane");
  const event = parseBrowserEvent(JSON.parse(bodies[0]?.split("\n")[2] ?? "null"));
  expect(event?.exception?.values?.map((v) => v.type)).toEqual(["TypeError", "Error"]);
  expect(event?.breadcrumbs?.map((b) => b.category)).toEqual(["ui.click", "fetch", "navigation"]);
});

describe("[P5-14] long texts are cut before they are scrubbed", () => {
  const scrubbed = (message: string): string =>
    scrubEvent(parseBrowserEvent({ message }) ?? {}).message ?? "refused";

  it("a hostile 64 KB message stays quick (it took 469 ms uncut)", () => {
    const hostile = `\nparams:${"\n    at a:1:1".repeat(5_000)}!`;
    const started = performance.now();
    scrubbed(hostile);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it("a text at the limit is kept whole; a longer one is cut and says so", () => {
    const whole = "word ".repeat(MAX_TEXT / 5).padEnd(MAX_TEXT, "x");
    expect(scrubbed(whole)).toBe(whole);
    const cut = scrubbed(`${whole} and more`);
    expect(cut.length).toBeLessThanOrEqual(MAX_TEXT + 6);
    expect(cut).toMatch(/word \[cut\]$/);
  });

  it.each([
    ["an email", "canary.jane@example.com", /canary|jane/],
    ["a spaced phone number", "+44 (0)7700 900 123", /77|\d{2}/],
    ["a bearer token", "Bearer canaryTokenValue", /canary/],
    ["a sign-in link", "https://moz.example/sign-in/confirm?token=canaryToken", /canary/],
  ])(
    "%s on the edge never leaves a piece behind, wherever the cut falls",
    (_what, value, piece) => {
      for (let kept = 1; kept <= value.length; kept++) {
        const start = MAX_TEXT - kept;
        const text = `${"a ".repeat(MAX_TEXT).slice(0, start - 1)} ${value} ${"b ".repeat(50)}`;
        expect(scrubbed(text), `${String(kept)} characters before the cut`).not.toMatch(piece);
      }
    },
  );

  it("a database error's bound values go, even where the cut leaves one that looks like a stack frame", () => {
    const frameLike = "\n    at canary value:1:1";
    const head = "\nparams: a,b";
    const text = `${head}${" c".repeat(MAX_TEXT / 2).slice(0, MAX_TEXT - head.length - frameLike.length - 1)}${frameLike} x and more ${"d ".repeat(50)}`;
    expect(scrubbed(text)).not.toContain("canary");
  });
});
