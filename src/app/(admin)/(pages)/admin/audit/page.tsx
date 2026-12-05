import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { FiltersDisclosure } from "@/components/ui/FiltersDisclosure";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { AuditExport } from "@/features/admin/audit/AuditExport";
import { AuditLogTable } from "@/features/admin/audit/AuditLogTable";
import {
  actionOptions,
  entityOptions,
  EXPORT_REFUSALS,
  NOTE_TEXT,
} from "@/features/admin/audit/view";
import {
  AUDIT_EXPORT_MAX_DAYS,
  AUDIT_MAX_VIEW_DAYS,
  auditFilterParams,
  auditRangeDays,
} from "@/lib/audit-log";
import { formatDateTime } from "@/lib/format-date";
import { gateAdminRoute } from "@/server/portal/gate";
import { readAuditLogPage } from "@/server/services/audit-log";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Audit log" };
export const dynamic = "force-dynamic";

/**
 * Audit log (P2-15, PRODUCT §16, SECURITY §12; plan docs/phases/P2-15-plan.md §3, §10): admin owner only (route gate,
 * the service's check, then RLS). Filters live in the URL (a GET form that works without JavaScript): actor, action,
 * entity and entity id, UK dates (last 7 days by default, at most 366). 50 rows a page, newest first; a row opens its
 * details. "Export CSV" asks for a fresh code, then downloads the same filters (≤ 92 days, ≤ 100,000 rows).
 */
export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/audit");
  const params = await searchParams;
  const page = await readAuditLogPage(scope, params);
  const f = page.filters;
  const query = auditFilterParams(f);
  const nextHref = page.next
    ? `/admin/audit?${new URLSearchParams([...query, ["cursor", page.next]]).toString()}`
    : null;
  const newestHref = `/admin/audit?${new URLSearchParams(query).toString()}`;
  const actorId = f.actor.kind === "user" ? f.actor.id : null;
  const inTeam = actorId !== null && page.team.some((m) => m.userId === actorId);
  const teamActor = f.actor.kind === "system" ? "system" : inTeam && actorId ? actorId : "";
  const pastedActor = actorId !== null && !inTeam ? actorId : "";
  const reason = params["export"];
  // Own keys only: a reason like "constructor" in the URL must not reach the prototype.
  const refusal =
    typeof reason === "string" && Object.hasOwn(EXPORT_REFUSALS, reason)
      ? (EXPORT_REFUSALS[reason] ?? null)
      : null;
  const tooLong = auditRangeDays(f) > AUDIT_EXPORT_MAX_DAYS;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-h1">Audit log</h1>
          <p className="text-body text-ink-2">
            Every recorded action, newest first. Only admin owners see this page.
          </p>
        </div>
        <AuditExport params={query} tooLong={tooLong} />
      </div>

      <Card className="p-4">
        <form
          role="search"
          aria-label="Filter the audit log"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
          data-testid="audit-filters"
        >
          <FiltersDisclosure
            active={
              [teamActor, pastedActor, f.action ?? "", f.entity ?? "", f.entityId ?? ""].filter(
                Boolean,
              ).length
            }
          >
            <Select
              label="Who"
              name="actor"
              defaultValue={teamActor}
              options={[
                { value: "", label: "Anyone" },
                { value: "system", label: "System" },
                ...page.team.map((m) => ({ value: m.userId, label: m.name })),
              ]}
            />
            <TextField
              label="Or a user id"
              name="actorId"
              defaultValue={pastedActor}
              maxLength={36}
              autoComplete="off"
              spellCheck={false}
            />
            <Select
              label="Action"
              name="action"
              defaultValue={f.action ?? ""}
              options={[{ value: "", label: "Any action" }, ...actionOptions()]}
            />
            <Select
              label="Entity"
              name="entity"
              defaultValue={f.entity ?? ""}
              options={[{ value: "", label: "Any entity" }, ...entityOptions()]}
            />
            <TextField
              label="Entity id"
              name="entityId"
              defaultValue={f.entityId ?? ""}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
            />
          </FiltersDisclosure>
          <TextField label="From" name="from" type="date" defaultValue={f.from} />
          <TextField label="To" name="to" type="date" defaultValue={f.to} />
          <div className="flex items-start gap-3 sm:pt-1.5">
            <Button type="submit" size={46}>
              Apply
            </Button>
            <Link href="/admin/audit" className={buttonClasses({ variant: "ghost", size: 46 })}>
              Clear
            </Link>
          </div>
        </form>
        <p className="text-small text-ink-2 mt-3">
          Days in UK time, up to {AUDIT_MAX_VIEW_DAYS} days at once.
        </p>
      </Card>

      {page.notes.length > 0 || refusal ? (
        <div role="status" className="flex flex-col gap-1" data-testid="audit-notes">
          {refusal ? (
            <p className="text-body text-danger" data-testid="audit-export-refused">
              {refusal}
            </p>
          ) : null}
          {page.notes.map((n) => (
            <p key={n} className="text-body text-ink-2">
              {NOTE_TEXT[n]}
            </p>
          ))}
        </div>
      ) : null}

      <AuditLogTable
        rows={page.rows.map((r) => ({
          id: r.id,
          when: formatDateTime(r.at),
          actorName: r.actorName,
          actorRole: r.actorRole,
          label: r.label,
          action: r.action,
          entity: r.entity,
          entityId: r.entityId,
          meta: r.meta,
        }))}
      />

      {nextHref || page.paged ? (
        <nav aria-label="Audit log pages" className="flex flex-wrap gap-3">
          {page.paged ? (
            <Link href={newestHref} className={buttonClasses({ variant: "ghost", size: 46 })}>
              Back to newest
            </Link>
          ) : null}
          {nextHref ? (
            <Link
              href={nextHref}
              className={buttonClasses({ variant: "orbit", size: 46 })}
              data-testid="audit-older"
            >
              Older entries
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
