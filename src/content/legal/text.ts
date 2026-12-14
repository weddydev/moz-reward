import type { LegalPage } from "./types";

/** Every word a reader sees on a policy page, in order (tests and the coverage check read it). */
export function legalPageText(page: LegalPage): string {
  const parts = [page.title, page.summary];
  for (const section of page.sections) {
    parts.push(section.heading);
    for (const block of section.blocks)
      parts.push(...(block.kind === "list" ? block.items : [block.text]));
  }
  return parts.join("\n");
}
