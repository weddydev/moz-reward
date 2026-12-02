import "server-only";
import { z } from "zod";
import { defineEmailTemplate } from "../define";
import { Para } from "../layout";

/**
 * Ops/security alert to the developers (P0-13, C-22): `critical`, never shed. The lines are built by
 * ops/alerts.ts from ids, hashes and counts only (`scrubDetail`); the template only lays them out.
 */
export const opsAlert = defineEmailTemplate({
  kind: "transactional",
  budget: "ops_alert",
  personal: [],
  props: z
    .object({
      subject: z.string().min(1).max(200),
      lines: z.array(z.string().max(20_000)).min(1).max(60),
    })
    .strict(),
  subject: (p) => p.subject,
  preview: (p) => p.lines[0] ?? p.subject,
  heading: (p) => p.subject,
  reason: "You're on this environment's ALERT_EMAILS list.",
  // The detail is pretty-printed JSON: keep its line breaks exactly.
  text: (p) => p.lines.join("\n"),
  Content: (p) => (
    <>
      {p.lines.map((line, i) =>
        line === "" ? null : (
          <Para key={i} small>
            <span style={{ whiteSpace: "pre-wrap", fontFamily: "Menlo, Consolas, monospace" }}>
              {line}
            </span>
          </Para>
        ),
      )}
    </>
  ),
});
