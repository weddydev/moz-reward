import "server-only";
import { randomBytes } from "node:crypto";
import type { SystemScope } from "@/server/authz/scope";
import {
  type MoveSet,
  type MoveSource,
  readMoveSource,
  recordShopExport,
} from "@/server/repos/shop-move";
import type { Keyring } from "@/server/security/field-crypto";
import { type ArchiveEntry, type ArchiveHeader, type ArchiveSummary, sealArchive } from "./archive";
import { sealMovedList } from "./moved-list";
import { readPhotoFiles } from "./photo-files";
import { type MovedPhoto, movedPhoto } from "./photos";
import { INSERT_ORDER, MOVE_PLAN, type MovedKey, type MoveRule } from "./plan";
import { type Refusal, refuseOn } from "./refusals";
import { type ExportContext, exportRow, type Row } from "./transform";

/**
 * TEMPORARY (T-34, removed after P6-01). The export of the named shops from staging (fu-B-p601tool step C; plan §2).
 * A dry run takes the same path, with a key nobody keeps and nowhere to write to, so it finds what a real run would.
 */
export type ExportRequest = {
  /** Shop codes: the allow-list. */
  readonly shops: readonly string[];
  /** `--exclude-user`: they move as tombstones. */
  readonly exclude: readonly string[];
  readonly environment: ArchiveHeader["source"]["environment"];
  readonly release: string;
  readonly keyring: Keyring;
  /** Null: a dry run. */
  readonly commit: {
    readonly runKey: Buffer;
    readonly listKey: Buffer;
    readonly write: (chunk: Buffer) => Promise<void>;
    readonly saveList: (text: string) => Promise<void>;
  } | null;
};

export type ExportReport = {
  readonly summary: ArchiveSummary;
  readonly shops: number;
  readonly notSuspended: number;
  readonly people: number;
  readonly excluded: number;
  readonly uploads: number;
};

const MOVED = INSERT_ORDER.filter((t): t is MovedKey => MOVE_PLAN[t].how === "move");

/** Whether the row is about someone who must not move in full (plan §5 "Tombstones"). */
function whose(table: MovedKey, row: Row, m: MoveSet): "moves" | "excluded" {
  const rule: MoveRule = MOVE_PLAN[table];
  if (rule.person === "none") return "moves";
  // An application names its person by address; one that isn't someone's who moves in full stopped the run already.
  return rule.person.columns.some((c) => {
    const id = row[c] ?? "";
    return m.excluded.has(id) || m.excludedMemberships.has(id);
  })
    ? "excluded"
    : "moves";
}

async function* entriesOf(
  source: MoveSource,
  m: MoveSet,
  codes: ReadonlyMap<string, string>,
  ctx: ExportContext,
  atEnd: () => Promise<void>,
): AsyncGenerator<ArchiveEntry> {
  const photos: MovedPhoto[] = [];
  const refusals: Refusal[] = [];
  const no = (kind: Refusal["kind"], shopId: string | null | undefined) => {
    const id = codes.get(shopId ?? "") ?? "";
    if (!refusals.some((r) => r.kind === kind && r.id === id)) refusals.push({ kind, id });
  };
  for (const table of MOVED)
    for await (const batch of source.rows(table, m)) {
      const rows = batch
        .map((row) => exportRow(table, row, whose(table, row, m), ctx))
        .filter((row) => row !== null);
      if (table === "uploads")
        for (const row of rows) {
          const photo = movedPhoto(row);
          if (typeof photo === "string") no("shop-picture-file", row["shopId"]);
          else photos.push(photo);
        }
      yield { kind: "rows", table, rows };
    }
  for (const photo of photos) {
    await source.keepAlive();
    const files = await readPhotoFiles(photo);
    if (typeof files === "string") no(files, photo.shopId);
    else for (const [key, bytes] of files) yield { kind: "photo", key, bytes };
  }
  // All of them at once, and before the last frame.
  refuseOn(refusals);
  // Before the last frame: an archive whose list wasn't saved never opens to its end.
  await atEnd();
}

export async function exportShops(
  scope: SystemScope,
  request: ExportRequest,
): Promise<ExportReport> {
  const { commit } = request;
  const { shops, counts, report } = await readMoveSource(scope, async (source) => {
    const database = await source.database();
    const named = await source.shops(request.shops);
    refuseOn(named.refusals);
    const { shops } = named;
    const waiting = shops.filter((s) => s.suspendedAt === null);
    const { set, refusals } = await source.moveSet(
      shops.map((s) => s.id),
      request.exclude,
    );
    refuseOn([
      ...refusals,
      ...(await source.refusals(shops, set)),
      ...(commit ? waiting.map((s) => ({ kind: "shop-not-suspended", id: s.code }) as const) : []),
    ]);

    const full = [...set.people].filter((id) => !set.excluded.has(id));
    const saveList = async () => {
      if (!commit) return;
      const people = await source.rights(set.shops, full);
      await commit.saveList(
        sealMovedList(commit.listKey, { shops: set.shops, people, excluded: request.exclude }),
      );
    };
    const summary = await sealArchive(
      commit?.runKey ?? randomBytes(32),
      {
        source: {
          environment: request.environment,
          systemId: database.systemId,
          databaseOid: database.databaseOid,
        },
        release: request.release,
        schema: database.schema,
        createdAt: new Date().toISOString(),
        // A dry run may come before the suspension; its header goes nowhere.
        shops: shops.map((s) => ({ id: s.id, suspendedAt: s.suspendedAt ?? database.at })),
      },
      entriesOf(
        source,
        set,
        new Map(shops.map((s) => [s.id, s.code])),
        {
          keyring: request.keyring,
          exportedAt: database.at,
          movedUsers: set.people,
          movedUploads: set.uploads,
        },
        saveList,
      ),
      commit?.write ?? (() => undefined),
    );
    const report: ExportReport = {
      summary,
      shops: shops.length,
      notSuspended: waiting.length,
      people: full.length,
      excluded: set.excluded.size,
      uploads: set.uploads.size,
    };
    const rows = Object.values(summary.tables).reduce((a, b) => a + b, 0);
    const counts = {
      people: full.length,
      excluded: set.excluded.size,
      rows,
      photos: summary.photos,
    };
    return { shops, counts, report };
  });
  if (commit) await recordShopExport(scope, shops, report.summary.digest, counts);
  return report;
}
