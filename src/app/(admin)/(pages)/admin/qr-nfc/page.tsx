import { BatchesList } from "@/features/admin/qr-nfc/BatchesList";
import { NewBatchCard } from "@/features/admin/qr-nfc/NewBatchCard";
import { ReplacementRequests } from "@/features/admin/qr-nfc/ReplacementRequests";
import { batchProgress, type BatchView, type TaskView } from "@/features/admin/qr-nfc/view";
import { formatDateTime } from "@/lib/format-date";
import { isStuckBatch } from "@/lib/nfc-tag";
import { gateAdminRoute } from "@/server/portal/gate";
import { readQrNfcPage } from "@/server/services/tag-batches";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "QR & NFC" };
export const dynamic = "force-dynamic";

/**
 * Admin QR & NFC (P2-14, PRODUCT §16): admin owner and support. Shops' NFC replacement requests (C-129), a new
 * batch of tag IDs with its printable sheet, and the latest batches with their tags' progress. One audited read.
 */
export default async function AdminQrNfcPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/qr-nfc");
  const page = await readQrNfcPage(scope);

  const tasks: TaskView[] = page.tasks.map((t) => ({
    id: t.id,
    shop: t.shopName,
    code: t.shopCode,
    tag: t.tagLabel,
    status:
      t.tagStatus === "replacement_requested" || t.tagStatus === "replacement_sent"
        ? t.tagStatus
        : "other",
    requestedBy: t.requestedByName ?? "a former team member",
    requestedAt: formatDateTime(t.requestedAt),
    sentTag: t.sentTagLabel,
    spares: t.spares.map((s) => ({ id: s.id, label: `${s.label} (${s.status})` })),
  }));
  const now = new Date();
  const batches: BatchView[] = page.batches.map((b) => ({
    id: b.id,
    ready: b.status === "ready",
    created: formatDateTime(b.createdAt),
    createdBy: b.createdByName ?? "a former admin",
    tags: b.shopCount * b.tagsPerShop,
    shops: b.shops.map((s) => ({ id: s.id, code: s.shopCode, name: s.name })),
    progress: batchProgress(b.counts),
    canShip: (b.counts["generated"] ?? 0) > 0,
    canActivate: (b.counts["generated"] ?? 0) + (b.counts["shipped"] ?? 0) > 0,
    failed: b.failed,
    canRegenerate: b.failed || isStuckBatch(b, now),
  }));

  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8"
      data-testid="admin-qr-nfc"
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">QR &amp; NFC</h1>
        <p className="text-body text-ink-2">
          NFC tag batches with printable sheets, and shops&apos; requests for a new tag.
        </p>
      </div>
      <ReplacementRequests tasks={tasks} />
      <NewBatchCard />
      <BatchesList batches={batches} />
    </div>
  );
}
