/**
 * A lazy `import()` that fails because its chunk couldn't be fetched (offline, a deploy replaced the file, the fetch
 * was cancelled by a navigation) is no bug: the next page load tries again. Anything else (the module threw while
 * evaluating, the loaded code failed) is one, and is reported (P3 close review LOW, P4-10 criterion 13).
 * The wording differs per bundler and browser: webpack's `ChunkLoadError`, Turbopack's "Failed to load chunk",
 * Chromium "Failed to fetch dynamically imported module", Firefox "error loading dynamically imported module",
 * WebKit "Importing a module script failed" or a plain "Load failed" TypeError.
 */
const CHUNK_MESSAGES = [
  /failed to load chunk/i,
  /loading (css )?chunk [\w-]+ failed/i,
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /^load failed$/i,
];

export function isChunkLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "ChunkLoadError") return true;
  return CHUNK_MESSAGES.some((re) => re.test(err.message));
}

/**
 * The `.catch` of a lazy loader: a chunk-load failure is dropped; any other error goes to `window.reportError`, an
 * `error` event the browser Sentry SDK's global handler captures (`src/lib/sentry-browser.ts`), so the loader needs
 * no Sentry import of its own. Without `reportError` (older browsers) it is thrown on a fresh task, with the same result.
 */
export function reportUnlessChunkLoad(err: unknown): void {
  if (isChunkLoadError(err)) return;
  const error = err instanceof Error ? err : new Error(String(err));
  if (typeof globalThis.reportError === "function") globalThis.reportError(error);
  else
    setTimeout(() => {
      throw error;
    }, 0);
}
