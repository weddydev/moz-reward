"use client";

import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { SidePanel } from "@/components/ui/SidePanel";
import { type Column, Table } from "@/components/ui/Table";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { entityLabel, metaValue } from "./view";

/** One Audit log row as the page sends it (dates already formatted on the server, meta already masked). */
export type AuditTableRow = {
  id: string;
  when: string;
  actorName: string;
  actorRole: string;
  label: string;
  action: string;
  entity: string;
  entityId: string | null;
  meta: Record<string, unknown>;
};

const COLUMNS: ReadonlyArray<Column<AuditTableRow>> = [
  { key: "when", header: "When", cell: (r) => r.when, width: "11rem" },
  {
    key: "actor",
    header: "Who",
    cell: (r) => (
      <span className="flex flex-col">
        <span className="[overflow-wrap:anywhere]">{r.actorName}</span>
        <span className="text-small text-ink-2">{r.actorRole}</span>
      </span>
    ),
    width: "12rem",
  },
  {
    key: "action",
    header: "Action",
    cell: (r) => (
      <span className="flex flex-col">
        <span>{r.label}</span>
        <span className="text-small text-ink-2 font-mono">{r.action}</span>
      </span>
    ),
    width: "16rem",
  },
  {
    key: "entity",
    header: "Entity",
    cell: (r) => (
      <span className="flex flex-col">
        <span>{entityLabel(r.entity)}</span>
        {r.entityId ? (
          <span className="text-small text-ink-2 font-mono [overflow-wrap:anywhere]">
            {r.entityId}
          </span>
        ) : null}
      </span>
    ),
    width: "14rem",
  },
];

/**
 * The Audit log's table (P2-15 plan §3, §10): newest first; a row opens a side panel with its details and its meta,
 * scrubbed again and with typed text masked on the server (design check MEDIUM 2). The IP hash is never sent.
 * Below lg each entry is a card that opens the same panel (P2-C close D2).
 */
export function AuditLogTable({ rows }: { rows: readonly AuditTableRow[] }): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [open, setOpen] = useState<AuditTableRow | null>(null);
  const [shown, setShown] = useState<AuditTableRow | null>(null);
  const show = (r: AuditTableRow): void => {
    setShown(r);
    setOpen(r);
  };
  const label = (r: AuditTableRow): string => `Open ${r.label}, ${r.when}`;
  const empty = (
    <div data-testid="audit-empty">
      <EmptyState title="No entries match" message="Try a wider date range or fewer filters." />
    </div>
  );
  return (
    <>
      {desktop ? (
        <Table
          caption="Audit log entries, newest first"
          columns={COLUMNS}
          rows={rows}
          rowKey={(r) => r.id}
          onRowClick={show}
          rowLabel={label}
          rowAttrs={(r) => ({ "data-testid": "audit-row", "data-action": r.action })}
          empty={empty}
        />
      ) : rows.length === 0 ? (
        <Card>{empty}</Card>
      ) : (
        // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert
        // until hydrated, so an early click waits for the live layout instead of being lost (KI-321).
        <ul
          aria-label="Audit log entries, newest first"
          className="flex flex-col gap-3"
          inert={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
        >
          {rows.map((r) => (
            <li key={r.id} data-testid="audit-row" data-action={r.action}>
              <Card>
                <button
                  type="button"
                  className="pressable flex w-full flex-col gap-1 rounded-[24px] p-4 text-left"
                  aria-label={label(r)}
                  onClick={() => {
                    show(r);
                  }}
                >
                  <span className="font-semibold">{r.label}</span>
                  <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                    {r.actorName} ({r.actorRole}) · {r.when}
                  </span>
                  <span className="text-small text-ink-2 font-mono [overflow-wrap:anywhere]">
                    {r.entityId
                      ? `${entityLabel(r.entity)} · ${r.entityId}`
                      : entityLabel(r.entity)}
                  </span>
                </button>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <SidePanel
        open={open !== null}
        onClose={() => {
          setOpen(null);
        }}
        title={shown?.label ?? "Entry"}
        description={shown?.when}
      >
        {shown ? (
          <dl className="flex flex-col gap-3" data-testid="audit-detail">
            <Detail term="Who" value={`${shown.actorName} (${shown.actorRole})`} />
            <Detail term="Action" value={shown.action} mono />
            <Detail
              term="Entity"
              value={shown.entityId ? `${shown.entity} · ${shown.entityId}` : shown.entity}
              mono
            />
            {Object.keys(shown.meta).length === 0 ? (
              <Detail term="Details" value="None recorded" />
            ) : (
              Object.entries(shown.meta).map(([k, v]) => (
                <Detail key={k} term={k} value={metaValue(v)} mono />
              ))
            )}
          </dl>
        ) : null}
      </SidePanel>
    </>
  );
}

function Detail({
  term,
  value,
  mono = false,
}: {
  term: string;
  value: string;
  mono?: boolean;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-small text-ink-2">{term}</dt>
      <dd className={mono ? "text-small font-mono [overflow-wrap:anywhere]" : "text-body"}>
        {value}
      </dd>
    </div>
  );
}
