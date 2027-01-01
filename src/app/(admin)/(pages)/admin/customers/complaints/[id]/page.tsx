import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { ComplaintActions } from "@/features/admin/customers/ComplaintActions";
import { displayName, memberIdText } from "@/features/admin/customers/view";
import { COMPLAINT_ABOUT, COMPLAINT_STATUS, complaintReference } from "@/lib/complaints";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { isAppError } from "@/server/errors";
import { gateAdminRoute } from "@/server/portal/gate";
import { readComplaintForAdmin } from "@/server/services/complaints";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Complaint" };
export const dynamic = "force-dynamic";

const ID = z.uuid();

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-small text-ink-2">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * One data protection complaint (P5-01 step E, C-314; COMPLAINTS_PROCESS §2; design check [23] [27]): what it is about,
 * the text, who made it (member ID, name, email; never the phone), the dates, and the next step. Admin owner and
 * support; each view is audited. A malformed, unknown or invisible id is the 404 page. After the customer's erasure
 * the text is gone and the record stays pseudonymous.
 */
export default async function AdminComplaintPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/customers/complaints/[id]");
  const { id } = await params;
  const parsed = ID.safeParse(id);
  if (!parsed.success) notFound();
  const c = await readComplaintForAdmin(scope, parsed.data.toLowerCase()).catch((err: unknown) => {
    if (isAppError(err) && err.code === "NOT_FOUND") notFound();
    throw err;
  });
  const erased = c.erasedAt !== null;
  const open = c.status !== "closed";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-8">
      <Link
        href="/admin/customers/requests"
        className="hit-44 text-small inline-flex items-center gap-1 self-start font-semibold underline-offset-2 hover:underline"
      >
        <Icon icon={ArrowLeft} size={16} />
        Data requests
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-h1 flex flex-wrap items-center gap-2">
          Complaint <span className="font-mono">{complaintReference(c.id)}</span>
          <Badge tone={c.overdue ? "warning" : c.status === "closed" ? "closed" : "open"}>
            {c.overdue ? "Acknowledgement overdue" : COMPLAINT_STATUS[c.status]}
          </Badge>
        </h1>
        <p className="text-body text-ink-2">{COMPLAINT_ABOUT[c.about]}</p>
      </div>
      <Card className="flex flex-col gap-4 p-5" data-testid="complaint-detail">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Fact label="Made by">
            {erased ? (
              "Former member"
            ) : (
              <Link
                href={`/admin/customers/${c.userId}`}
                className="hit-44 inline-block font-semibold underline-offset-2 hover:underline"
              >
                {displayName(c.name ?? "")}
              </Link>
            )}
          </Fact>
          <Fact label="Member ID">
            <span className="font-mono">
              {erased || !c.memberId ? "—" : memberIdText(c.memberId)}
            </span>
          </Fact>
          <Fact label="Email">{erased ? "—" : (c.email ?? "—")}</Fact>
          <Fact label="Received">{formatDateTime(c.createdAt)}</Fact>
          <Fact label="Acknowledge by">{formatDate(c.ackDueAt)}</Fact>
          <Fact label="Acknowledged">
            {c.acknowledgedAt ? formatDateTime(c.acknowledgedAt) : "Not yet"}
          </Fact>
          <Fact label="Closed">{c.closedAt ? formatDateTime(c.closedAt) : "Not yet"}</Fact>
        </dl>
        <div className="flex flex-col gap-1">
          <h2 className="text-h3">What happened</h2>
          {c.details === null ? (
            <p className="text-body text-ink-2" data-testid="complaint-text-removed">
              Text removed when the account was deleted.
            </p>
          ) : (
            <p
              className="text-body [overflow-wrap:anywhere] whitespace-pre-line"
              data-testid="complaint-text"
            >
              {c.details}
            </p>
          )}
        </div>
        {open ? (
          <ComplaintActions id={c.id} status={c.status === "open" ? "open" : "acknowledged"} />
        ) : null}
      </Card>
    </div>
  );
}
