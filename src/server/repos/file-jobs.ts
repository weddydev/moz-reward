import "server-only";
import { sql } from "drizzle-orm";
import type { Scope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { withScope } from "./_base";

/**
 * fix-qa-1212 group 1 (plan "Security design check" M1–M4, S3–S5): which of a screen's files have a job that failed
 * for good (the newest outbox row of that file is dead-lettered). `file_jobs_failed` (migration 0133) checks the
 * scope and the role per job, and answers refs only, never the error. A kit's ref is its kind; the definer adds the
 * caller's own shop. Every other ref is the id of a row the caller has already read under its own scope: callers
 * pass rows' ids from their own scoped reads, never ids taken straight from a request.
 */
export const FILE_JOBS = [
  "pdf/kit",
  "pdf/tag-batch",
  "pdf/invoice",
  "pdf/credit-note",
  "pdf/invoice-intl",
  "pdf/credit-note-intl",
  "pdf/receipt",
  "images/offer-banner",
] as const;
export type FileJob = (typeof FILE_JOBS)[number];

/** The definer's limit per call. */
export const FILE_REFS_MAX = 20;

const REF = /^[A-Za-z0-9-]{1,64}$/;

export async function readFailedFileRefs(
  scope: Scope,
  job: FileJob,
  refs: readonly string[],
  tx?: Transaction,
): Promise<Set<string>> {
  const wanted = [...new Set(refs)];
  if (wanted.length === 0) return new Set();
  if (wanted.length > FILE_REFS_MAX) {
    throw new Error(`readFailedFileRefs: at most ${String(FILE_REFS_MAX)} refs`);
  }
  if (!wanted.every((r) => REF.test(r))) throw new Error("readFailedFileRefs: malformed ref");
  // admin-scope: not a cross-shop read: refs of rows the caller already read; the definer answers booleans per ref
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ ref: string }>(
        sql`SELECT f AS ref FROM public.file_jobs_failed(${job}, ${sql.param(wanted)}::text[]) AS f`,
      ),
    tx,
  );
  return new Set([...rows].map((r) => r.ref));
}

/** The same read for a longer list (a page of up to 50 rows): asked in chunks of FILE_REFS_MAX, in order. */
export async function readFailedFileRefsChunked(
  scope: Scope,
  job: FileJob,
  refs: readonly string[],
  tx?: Transaction,
): Promise<Set<string>> {
  const wanted = [...new Set(refs)];
  const failed = new Set<string>();
  for (let i = 0; i < wanted.length; i += FILE_REFS_MAX) {
    for (const ref of await readFailedFileRefs(scope, job, wanted.slice(i, i + FILE_REFS_MAX), tx))
      failed.add(ref);
  }
  return failed;
}
