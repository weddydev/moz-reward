"use client";

import { useState } from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import { SidePanel } from "@/components/ui/SidePanel";
import { type Column, Table } from "@/components/ui/Table";
import { metaValue } from "./view";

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
        <span>{r.entity}</span>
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
 */
export function AuditLogTable({ rows }: { rows: readonly AuditTableRow[] }): React.JSX.Element {
  const [open, setOpen] = useState<AuditTableRow | null>(null);
  const [shown, setShown] = useState<AuditTableRow | null>(null);
  return (
    <>
      <Table
        caption="Audit log entries, newest first"
        columns={COLUMNS}
        rows={rows}
        rowKey={(r) => r.id}
        onRowClick={(r) => {
          setShown(r);
          setOpen(r);
        }}
        rowLabel={(r) => `Open ${r.label}, ${r.when}`}
        rowAttrs={(r) => ({ "data-action": r.action })}
        empty={
          <div data-testid="audit-empty">
            <EmptyState
              title="No entries match"
              message="Try a wider date range or fewer filters."
            />
          </div>
        }
      />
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
