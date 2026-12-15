/**
 * Runs `run` now, or once the phone is back online; returns the cancel. For code that loads after the page (P5-02): a
 * chunk asked for with no network is an uncaught "Load failed" on WebKit, whoever catches the import (KI-369).
 */
export function whenOnline(run: () => void): () => void {
  if (navigator.onLine) {
    run();
    return () => undefined;
  }
  window.addEventListener("online", run, { once: true });
  return () => {
    window.removeEventListener("online", run);
  };
}
