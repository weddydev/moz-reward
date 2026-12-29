// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { initBrowserSentry } from "@/lib/sentry-browser";
import { parseBrowserEvent } from "./browser-event";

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
