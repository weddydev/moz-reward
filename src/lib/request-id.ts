/**
 * Request ids (SECURITY §5): an incoming `x-request-id` is kept only when well-formed (strict charset, bounded
 * length), else a new one is made, so a client-chosen or malformed value never reaches logs or headers. The proxy
 * applies the same pattern (src/proxy.ts keeps its own copy: it is lock-required; a test keeps the two equal); route
 * handlers and actions read the header through this too, because a prefetch-flagged request can skip the proxy
 * (P5-07, FOLLOWUPS L314).
 */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export function requestIdOr(
  incoming: string | null | undefined,
  fresh: () => string = () => globalThis.crypto.randomUUID(),
): string {
  return incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : fresh();
}
