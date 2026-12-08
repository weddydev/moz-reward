import "server-only";

/**
 * A cap on share-card renders running at once in one process (P3-D close security L4). A render is CPU-heavy
 * (Satori + resvg) and the route's rate limits fail open when Redis is down, so this is the bound that always holds:
 * past `max`, a request is refused at once (the caller answers 503 with Retry-After) instead of queueing work.
 */
export type RenderGate = {
  /** Runs `work` in a free slot, or returns null without running it when every slot is busy. */
  run<T>(work: () => Promise<T>): Promise<T | null>;
  readonly busy: number;
};

export function renderGate(max: number): RenderGate {
  if (!Number.isInteger(max) || max < 1)
    throw new RangeError("renderGate: max must be a whole number ≥ 1");
  let busy = 0;
  return {
    async run<T>(work: () => Promise<T>): Promise<T | null> {
      if (busy >= max) return null;
      busy += 1;
      try {
        return await work();
      } finally {
        busy -= 1;
      }
    },
    get busy() {
      return busy;
    },
  };
}
