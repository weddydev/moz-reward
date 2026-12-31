import { beforeEach, describe, expect, it, vi } from "vitest";
import { initBrowserSentry } from "./sentry-browser";
import type { BrowserOptions, ErrorEvent } from "@sentry/browser";

const init = vi.hoisted(() => vi.fn<(options: BrowserOptions) => void>());
vi.mock("@sentry/browser", () => {
  const integration = (): object => ({});
  return {
    init,
    breadcrumbsIntegration: integration,
    dedupeIntegration: integration,
    globalHandlersIntegration: integration,
    httpContextIntegration: integration,
    linkedErrorsIntegration: integration,
  };
});

const APP = "https://app.example";
const event = (...values: string[]): ErrorEvent => ({
  type: undefined,
  exception: { values: values.map((value) => ({ type: "TypeError", value })) },
});
let send: (e: ErrorEvent) => unknown;

beforeEach(() => {
  vi.stubGlobal("location", { origin: APP });
  init.mockClear();
  initBrowserSentry();
  const beforeSend = init.mock.calls[0]?.[0].beforeSend;
  if (!beforeSend) throw new Error("beforeSend is not set");
  send = (e) => beforeSend(e, {});
});

describe("[P5-14] Safari's cancelled page loads are not reported (KI-64)", () => {
  it.each([
    `${APP}/wallet?_rsc=1ab2c due to access control checks.`,
    `Fetch API cannot load ${APP}/shops/x?tab=offers&_rsc=1ab2c due to access control checks.`,
    `${APP}/api/sse/me due to access control checks.`,
    `${APP}/api/sse/shop/0193a1b2-0000-7000-8000-000000000001 due to access control checks.`,
    `${APP}/api/me/member-qr due to access control checks.`,
    `${APP}/api/me/celebration due to access control checks.`,
  ])("drops %s", (message) => {
    expect(send(event(message))).toBeNull();
  });

  it("dropped reports don't use up the page's ten", () => {
    for (let i = 0; i < 12; i++)
      send(event(`${APP}/wallet?_rsc=${String(i)} due to access control checks.`));
    expect(send(event("a real error"))).not.toBeNull();
  });
});

describe("[P5-14] real load failures are still reported", () => {
  it.each([
    // The same words for a lost connection and for a cancelled load: never dropped.
    "Load failed",
    "Failed to fetch",
    "The network connection was lost.",
    "ChunkLoadError: Failed to load chunk /_next/static/chunks/a.js from module 1",
    // A request of ours that is on no list, and another site's refusal (CORS).
    `${APP}/api/exports/latest due to access control checks.`,
    "https://cdn.example/a.json?_rsc=1 due to access control checks.",
    `Origin ${APP} is not allowed by Access-Control-Allow-Origin.`,
    `${APP}/wallet?_rsc=1ab2c answered 500`,
    "https://[ due to access control checks.",
  ])("reports %s", (message) => {
    expect(send(event(message))).not.toBeNull();
  });

  it("reports an error of ours that a cancelled load caused, and an event without an exception", () => {
    const cancelled = `${APP}/wallet?_rsc=1 due to access control checks.`;
    expect(send(event(cancelled, "The card could not be shown"))).not.toBeNull();
    expect(send({ type: undefined, message: "a message" })).not.toBeNull();
  });
});
