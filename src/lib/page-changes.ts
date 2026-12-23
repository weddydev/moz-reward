/**
 * What the page adds and removes, for everything that has to know (P5-14). One `MutationObserver` on `<body>` for the
 * app, however many listen: each gets the same records, in the order they subscribed. The observer runs only while
 * something listens.
 */
import { reportUnlessChunkLoad } from "./chunk-load";

type Listener = (records: readonly MutationRecord[]) => void;

const listeners = new Set<Listener>();
let observer: MutationObserver | null = null;

function tell(records: readonly MutationRecord[]): void {
  for (const listener of [...listeners])
    try {
      listener(records);
    } catch (err) {
      // As with an observer each: one that throws is reported, and the others still hear.
      reportUnlessChunkLoad(err);
    }
}

/** Calls `listener` after nodes were added or removed anywhere in `<body>`; returns the function that stops. */
export function onPageChange(listener: Listener): () => void {
  listeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(tell);
    observer.observe(document.body, { childList: true, subtree: true });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    observer?.disconnect();
    observer = null;
  };
}
