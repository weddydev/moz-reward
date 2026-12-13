/** Plan-text checks with no database (unit-tested in `plan-scan.test.ts`; used by `explain.ts`, KI-358). */

/**
 * The scan nodes of `plan` that read one of `tables` without a key: a `Seq Scan`, or an index/bitmap scan with no
 * `Index Cond` / `Recheck Cond` (a walk over the whole index, as `forceIndex` produces when no key can be used). Each
 * entry is the node's header line; empty = every read of those tables is a keyed lookup.
 */
export function unkeyedScans(plan: string, tables: readonly string[]): string[] {
  const lines = plan.split("\n");
  const on = new RegExp(`\\bon (${tables.join("|")})\\b`);
  const isNode = (l: string) => /^\s*(->\s+)?[A-Z][^(]*? {2}\(cost=/.test(l);
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!isNode(line) || !on.test(line) || !/Scan/.test(line)) return;
    if (/Seq Scan/.test(line)) return void out.push(line.trim());
    const details: string[] = [];
    for (let j = i + 1; j < lines.length && !isNode(lines[j] as string); j += 1)
      details.push(lines[j] as string);
    if (!details.some((d) => /^\s*(Index Cond|Recheck Cond):/.test(d))) out.push(line.trim());
  });
  return out;
}
