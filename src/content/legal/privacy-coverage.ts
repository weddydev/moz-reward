/**
 * The Privacy Policy coverage list (P5-05): `docs/compliance/PRIVACY_COVERAGE.md`, a table beside the ROPA that maps
 * every ROPA row and every ARCHITECTURE §4 table to the words the Privacy Policy uses for it, or to the reason it is
 * left out. `privacy-coverage.test.ts` reads it, so a new ROPA row or table fails until someone decides.
 */
export type CoverageRow = {
  /** `ROPA <id>` and table names. */
  sources: string[];
  category: string;
  /** Phrases that must each appear on the Privacy Policy (case-insensitive). Empty → `excluded` says why. */
  words: string[];
  excluded: string;
};

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

const list = (cell: string): string[] =>
  cell
    .split(";")
    .map((s) => s.trim().replaceAll("`", ""))
    .filter(Boolean);

/** Rows of the first table whose header starts `| Sources |`; throws on a row without its four cells. */
export function parseCoverage(markdown: string): CoverageRow[] {
  const lines = markdown.split("\n");
  const head = lines.findIndex((l) => l.startsWith("| Sources |"));
  if (head < 0) throw new Error("coverage table not found");
  const rows: CoverageRow[] = [];
  for (const line of lines.slice(head + 2)) {
    if (!line.startsWith("|")) break;
    const c = cells(line);
    if (c.length !== 4) throw new Error(`coverage row needs 4 cells: ${line}`);
    const [sources = "", category = "", words = "", excluded = ""] = c;
    rows.push({ sources: list(sources), category, words: list(words), excluded });
  }
  return rows;
}
