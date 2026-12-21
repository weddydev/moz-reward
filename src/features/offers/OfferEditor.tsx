"use client";

import {
  ChevronLeft,
  Eye,
  FileText,
  Gift,
  Image as ImageIcon,
  Lock,
  Send,
  Smartphone,
  Zap,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { TransitionLink } from "@/components/motion";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { LiquidChoice } from "@/components/ui/LiquidChoice";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { SEGMENT_LABELS } from "@/features/customers/view";
import { PlanLock, PlanLockNotice } from "@/features/dashboard/PlanLock";
import type { OfferBodyData } from "@/features/offers-feed/OfferBody";
import { waitForUpload } from "@/features/uploads/upload-client";
import { formatDayTime } from "@/lib/announcements";
import type { BannerTemplateTexts } from "@/lib/content-settings";
import { countryName } from "@/lib/countries";
import { reducedMotionNow } from "@/lib/motion/anim";
import {
  dropEndsAt,
  OFFER_LIMITS,
  OFFER_MESSAGES,
  OFFER_SEGMENTS,
  type OfferAudience,
  type OfferKind,
  type OfferPhase,
  type OfferSegment,
} from "@/lib/offers/rules";
import { useHydrated } from "@/lib/use-hydrated";
import type { OfferShop } from "@/server/repos/offers";
import {
  createOfferAction,
  deleteDraftOfferAction,
  publishOfferAction,
  renderBannerAction,
  updateOfferAction,
} from "./actions";
import { BannerBuilder } from "./BannerBuilder";
import { callAction } from "./call-action";
import {
  checkSpec,
  counter,
  type Draft,
  type EditorSource,
  type FieldErrors,
  firstErrors,
  formProblems,
  dropEndTime,
  fromShopFields,
  headlineFromTitle,
  initialDraft,
  type OfferTab,
  toOfferFields,
} from "./editor-model";
import { OfferPreview } from "./OfferPreview";
import { EndEarlyDialog } from "./OffersBoard";
import { useBannerImage } from "./use-banner-image";
import { endLabel } from "./when";

/** Where the editor stands with an existing offer (edit page); null on the new-offer page. */
export type EditorOffer = {
  id: string;
  status: "draft" | "live" | "ended" | "removed";
  phase: OfferPhase;
  /** A live offer whose start has passed: the start can't move. */
  started: boolean;
  claimedCount: number;
};

type Intent = "draft" | "publish" | "save";
type Stage = null | "banner" | "saving";

const AUDIENCE_HINTS: Readonly<Record<OfferAudience, string>> = {
  all: "Anyone who sees your offers can claim it.",
  members: "Only people who have joined your rewards.",
  segment: "Only the group of members you choose below.",
};

/** The publish toast's second sentence when members will be told (now, or at a later start; the shop's clock). */
function noticeToast(sendAt: Date | string, now: Date, country: string | undefined): string {
  const at = new Date(sendAt);
  return at.getTime() - now.getTime() > 60_000
    ? `Members will be told when it starts (${formatDayTime(at, undefined, country)}).`
    : "Telling your members now.";
}

/**
 * Create or edit an offer (P3-04, DESIGN §15 screen 17, reference d17; plan §5): the type (shop offer or Daily
 * Drop), details with counters, validity on the shop's clock, audience, 18+, claims and stock, the banner builder, and the
 * live phone preview (a sticky column from 1024 px, a sheet on phones). Save draft / Publish on a new or draft
 * offer, Save changes and End early on a live one; a live offer's locked fields are shown read-only with the
 * reason. Publishing renders the banner first ("Preparing banner…"). A paused plan or a missing permission
 * disables the form with the reason; the server checks everything again.
 */
export function OfferEditor({
  shopId,
  shop,
  bannerTexts,
  offer,
  source,
  nowIso,
  canManage,
  dropTakenToday,
  locks,
  noticeLine = null,
  country,
}: {
  shopId: string;
  shop: OfferShop;
  /** The banner templates' names and suggested headlines (`banner_template_texts`, P4-09), read by the page. */
  bannerTexts: BannerTemplateTexts;
  offer: EditorOffer | null;
  /** The offer being edited, or the copy's source (Re-post), or null. */
  source: EditorSource | null;
  /** The server's clock when the page was made (the form's default dates; the same on server and browser). */
  nowIso: string;
  canManage: boolean;
  dropTakenToday: boolean;
  locks: { offer: string | null; drop: string | null };
  /** P3-08: a published offer's notification, in a line (the choice is made at publish only). */
  noticeLine?: string | null;
  /** DI-03: the shop's country, from its row: the form's dates and times are on its clock (none: the UK). */
  country?: string;
}): React.JSX.Element {
  const router = useRouter();
  // The editor's segment can hydrate after the root's `data-hydrated`; text typed before that would be put back by
  // React and a click would find no handler (KI-137), so the form waits for React.
  const hydrated = useHydrated();
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const [draft, setDraft] = useState<Draft>(() => {
    const d = initialDraft(source, now, { country });
    // A copy can't be a Drop while today's is up: it opens as a shop offer.
    return !offer && d.kind === "daily_drop" && dropTakenToday ? { ...d, kind: "shop" } : d;
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const errorIds = useId();
  const [stage, setStage] = useState<Stage>(null);
  const [uploading, setUploading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The last banner rendered for this form: reused while its spec is unchanged (saving twice renders once).
  const rendered = useRef<{ key: string; uploadId: string } | null>(
    source?.banner?.spec
      ? { key: JSON.stringify(source.banner.spec), uploadId: source.banner.uploadId }
      : null,
  );

  // A refused save: to the first field that needs changing.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tries === 0) return;
    const field = root.current?.querySelector<HTMLElement>("[aria-invalid=true]");
    const at = field ?? root.current?.querySelector<HTMLElement>("[role=alert]");
    field?.focus({ preventScroll: true });
    at?.scrollIntoView({ block: "center", behavior: reducedMotionNow() ? "auto" : "smooth" });
  }, [tries]);

  const isNew = offer === null;
  const isDraft = isNew || offer.status === "draft";
  const isLive = !isNew && (offer.phase === "running" || offer.phase === "scheduled");
  const closed = !isNew && !isDraft && !isLive;
  const drop = draft.kind === "daily_drop";
  const dropEnds = dropEndTime(now, country);
  const planLock = drop ? locks.drop : locks.offer;
  const readOnlyReason = !canManage
    ? OFFER_MESSAGES.noPermission
    : closed
      ? OFFER_MESSAGES.notEditable
      : null;
  const formLock = readOnlyReason ?? planLock;
  const busy = stage !== null || uploading;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void => {
    setDraft((d) => ({ ...d, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  // Preview: the deferred spec keeps typing smooth while the SVG is rebuilt.
  const deferredSpec = useDeferredValue(draft.spec);
  const checked = useMemo(() => checkSpec(deferredSpec), [deferredSpec]);
  const liveBanner = useBannerImage(checked.ok ? checked.spec : null, deferredSpec.template);
  const banner = draft.bannerMode === "upload" ? (draft.upload?.url ?? null) : liveBanner;
  const preview = (
    <OfferPreview
      offer={previewOffer(draft, shop, banner, now, country)}
      category={shop.category}
      now={nowIso}
    />
  );

  /** The banner the save names: the own upload, or the template rendered (and waited for) on the server. */
  async function bannerFor(
    intent: Intent,
  ): Promise<{ ok: true; id: string | null } | { ok: false }> {
    if (draft.bannerMode === "upload") return { ok: true, id: draft.upload?.uploadId ?? null };
    const c = checkSpec(draft.spec);
    if (!c.ok) {
      // A draft may be saved without its banner; publishing needs one.
      if (intent === "draft") return { ok: true, id: null };
      setErrors((e) => ({ ...e, ...c.errors }));
      return { ok: false };
    }
    if (rendered.current?.key === c.key) return { ok: true, id: rendered.current.uploadId };
    setStage("banner");
    const res = await callAction(() => renderBannerAction({ shopId, spec: c.spec }));
    if (!res.ok) {
      setErrors((e) => ({ ...e, banner: res.error.message }));
      return { ok: false };
    }
    const out = await waitForUpload({
      shopId,
      uploadId: res.data.uploadId,
      words: { failed: OFFER_MESSAGES.bannerFailed, slow: OFFER_MESSAGES.bannerSlow },
    });
    if (!out.ok) {
      setErrors((e) => ({ ...e, banner: out.message }));
      return { ok: false };
    }
    rendered.current = { key: c.key, uploadId: out.uploadId };
    return { ok: true, id: out.uploadId };
  }

  async function submit(intent: Intent): Promise<void> {
    if (busy) return;
    setErrors({});
    setFormError(null);
    try {
      // Every problem the form can see, before the banner is made.
      const problems = formProblems(draft, intent !== "draft", country);
      if (problems) {
        setErrors(problems);
        setTries((n) => n + 1);
        return;
      }
      const banner = await bannerFor(intent);
      if (!banner.ok) {
        setTries((n) => n + 1);
        return;
      }
      const fields = toOfferFields(draft, banner.id, country);
      if (!fields.ok) return; // checked above
      setStage("saving");
      const res = isNew
        ? await callAction(() =>
            createOfferAction({
              shopId,
              kind: draft.kind,
              publish: intent === "publish",
              ...fields.fields,
            }),
          )
        : await callAction(async () => {
            const saved = await updateOfferAction({ shopId, offerId: offer.id, ...fields.fields });
            if (!saved.ok || intent !== "publish") return saved;
            return publishOfferAction({ shopId, offerId: offer.id });
          });
      if (!res.ok) {
        const fe = firstErrors(res.error.fieldErrors);
        if (fe["bannerUploadId"]) fe["banner"] = fe["bannerUploadId"];
        setErrors(fe);
        setFormError(res.error.message);
        setTries((n) => n + 1);
        return;
      }
      const notice = res.data.notice;
      if (notice?.notice === "not_notified") toast(notice.message, "info");
      else
        toast(
          intent === "draft"
            ? "Draft saved."
            : intent === "publish"
              ? notice
                ? `Published. ${noticeToast(notice.sendAt, new Date(), country)}`
                : "Published."
              : notice
                ? `Saved. ${noticeToast(notice.sendAt, new Date(), country)}`
                : "Saved.",
          "success",
        );
      const tab: OfferTab =
        intent === "draft"
          ? "drafts"
          : !drop && !draft.startNow && isScheduled(draft, now, country)
            ? "scheduled"
            : "live";
      router.push(tab === "live" ? "/dashboard/offers" : `/dashboard/offers?tab=${tab}`);
    } finally {
      setStage(null);
    }
  }

  const ids = { type: useId() };
  const audienceLocked = !isDraft;
  const ageLocked = !isDraft && source?.ageRestricted === true;
  const startLocked = !isNew && offer.started;
  const minClaims = !isDraft && source ? source.claimsPerCustomer : 1;

  // Nothing to fill in for someone who can't create offers: say why and go back.
  if (isNew && !canManage) {
    return (
      <div
        className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:py-8"
        data-testid="offer-editor"
      >
        <h1 className="text-h1">New offer</h1>
        <div
          role="note"
          className="border-line bg-surface-2 text-small flex items-start gap-2 rounded-2xl border p-4"
          data-testid="offer-read-only"
        >
          <Icon icon={Lock} size={16} className="text-ink-2 mt-0.5 shrink-0" />
          <span>{OFFER_MESSAGES.noPermission}</span>
        </div>
        <TransitionLink
          href="/dashboard/offers"
          className="hit-44 text-small inline-flex w-fit items-center gap-1 font-semibold underline underline-offset-2"
        >
          <Icon icon={ChevronLeft} size={16} />
          Back to offers
        </TransitionLink>
      </div>
    );
  }

  const title = isNew
    ? source
      ? drop
        ? "Re-post Daily Drop"
        : "New offer (copy)"
      : "New offer"
    : closed
      ? "Offer"
      : "Edit offer";

  return (
    <div
      ref={root}
      className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 py-6 sm:py-8"
      data-testid="offer-editor"
    >
      <div className="flex flex-col gap-2">
        <TransitionLink
          href="/dashboard/offers"
          className="hit-44 text-small text-ink-2 inline-flex w-fit items-center gap-1 font-semibold"
        >
          <Icon icon={ChevronLeft} size={16} />
          Offers
        </TransitionLink>
        <h1 className="text-h1">{title}</h1>
        <p className="text-body text-ink-2">
          {isNew
            ? "Create an offer or Daily Drop to bring more customers to your shop."
            : closed
              ? "This offer has finished. Here is what customers saw."
              : "Changes show to customers as soon as you save them."}
        </p>
      </div>
      {readOnlyReason ? (
        <div
          role="note"
          className="border-line bg-surface-2 text-small flex items-start gap-2 rounded-2xl border p-4"
          data-testid="offer-read-only"
        >
          <Icon icon={Lock} size={16} className="text-ink-2 mt-0.5 shrink-0" />
          <span>{readOnlyReason}</span>
        </div>
      ) : (
        <PlanLockNotice reason={planLock} />
      )}
      <fieldset
        disabled={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
        data-offer-form=""
        className="contents"
      >
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-5">
            <PlanLock reason={formLock}>
              <Section icon={Gift} title="Choose offer type" testId="offer-type">
                {isNew ? (
                  <LiquidChoice<OfferKind>
                    label="Offer type"
                    value={draft.kind}
                    onChange={(k) => {
                      set("kind", k);
                    }}
                    disabled={formLock !== null}
                    options={[
                      {
                        value: "shop",
                        label: "Shop offer",
                        detail: "Runs 1–30 days",
                      },
                      {
                        value: "daily_drop",
                        label: "Daily Drop",
                        detail: dropTakenToday
                          ? `Next one after ${dropEnds ?? "midnight"}`
                          : locks.drop
                            ? "Paused with your plan"
                            : "Today only, 1 a day",
                        disabled: dropTakenToday || locks.drop !== null,
                      },
                    ]}
                  />
                ) : (
                  <p className="text-body flex items-center gap-2" id={ids.type}>
                    <Icon icon={drop ? Zap : Gift} size={18} className="text-gold-deep" />
                    <span className="font-semibold">{drop ? "Daily Drop" : "Shop offer"}</span>
                    <span className="text-small text-ink-2">The type can&apos;t change.</span>
                  </p>
                )}
              </Section>
              <div className="grid items-start gap-5 xl:grid-cols-2">
                <Section icon={FileText} title="Offer details" testId="offer-details">
                  <TextField
                    label="Title"
                    value={draft.title}
                    maxLength={OFFER_LIMITS.title * 2}
                    onChange={(e) => {
                      const title = e.target.value;
                      setDraft((d) => ({
                        ...d,
                        title,
                        spec: d.headlineTouched
                          ? d.spec
                          : { ...d.spec, headline: headlineFromTitle(title) },
                      }));
                      setErrors((er) => ({ ...er, title: undefined }));
                    }}
                    hint={counter(draft.title, OFFER_LIMITS.title)}
                    error={errors["title"]}
                    errorKey={tries}
                    data-testid="offer-title"
                  />
                  <TextArea
                    label="Description"
                    rows={3}
                    value={draft.description}
                    maxLength={OFFER_LIMITS.description * 2}
                    onChange={(e) => {
                      set("description", e.target.value);
                    }}
                    hint={counter(draft.description, OFFER_LIMITS.description)}
                    error={errors["description"]}
                    errorKey={tries}
                    data-testid="offer-description"
                  />
                  <TextArea
                    label="Terms & conditions (optional)"
                    rows={3}
                    value={draft.terms}
                    maxLength={OFFER_LIMITS.terms * 2}
                    onChange={(e) => {
                      set("terms", e.target.value);
                    }}
                    hint={counter(draft.terms, OFFER_LIMITS.terms)}
                    error={errors["terms"]}
                    errorKey={tries}
                    data-testid="offer-terms"
                  />
                  <Validity
                    draft={draft}
                    set={set}
                    errors={errors}
                    tries={tries}
                    startLocked={startLocked}
                    now={now}
                    country={country}
                  />
                  <div className="flex flex-col gap-2" data-testid="offer-audience">
                    <span className="text-body font-semibold">Who can claim it</span>
                    <LiquidChoice<OfferAudience>
                      label="Who can claim it"
                      value={draft.audience}
                      onChange={(a) => {
                        set("audience", a);
                      }}
                      disabled={audienceLocked || formLock !== null}
                      options={[
                        { value: "all", label: "Everyone" },
                        { value: "members", label: "Members" },
                        { value: "segment", label: "A group" },
                      ]}
                      describedBy={errors["audience"] ? `${errorIds}-audience` : undefined}
                      invalid={Boolean(errors["audience"])}
                    />
                    <p className="text-small text-ink-2">{AUDIENCE_HINTS[draft.audience]}</p>
                    {draft.audience === "segment" ? (
                      <Select
                        label="Group"
                        value={draft.segment}
                        disabled={audienceLocked}
                        onChange={(e) => {
                          set("segment", e.target.value as OfferSegment);
                        }}
                        options={OFFER_SEGMENTS.map((s) => ({
                          value: s,
                          label: SEGMENT_LABELS[s],
                        }))}
                        error={errors["audienceSegment"]}
                        errorKey={tries}
                        data-testid="offer-segment"
                      />
                    ) : null}
                    {audienceLocked ? (
                      <LockedNote>{OFFER_MESSAGES.audienceLocked}</LockedNote>
                    ) : null}
                    {errors["audience"] ? (
                      <ErrorLine id={`${errorIds}-audience`}>{errors["audience"]}</ErrorLine>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-1">
                    <Switch
                      checked={draft.ageRestricted}
                      onCheckedChange={(v) => {
                        set("ageRestricted", v);
                      }}
                      disabled={ageLocked}
                      label="18+ only"
                      description="For alcohol and other age-restricted items. Staff check ID when it's used."
                      errorId={errors["ageRestricted"] ? `${errorIds}-age` : undefined}
                    />
                    {ageLocked ? <LockedNote>{OFFER_MESSAGES.ageLocked}</LockedNote> : null}
                    {errors["ageRestricted"] ? (
                      <ErrorLine id={`${errorIds}-age`}>{errors["ageRestricted"]}</ErrorLine>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-1" data-testid="offer-notify">
                    {isDraft ? (
                      <Switch
                        checked={draft.notify}
                        onCheckedChange={(v) => {
                          set("notify", v);
                        }}
                        label="Tell your members"
                        description="A push and an inbox notice when it starts, to members who get offers from you. It uses one of your 2 notices a week; if both are used, it still publishes."
                      />
                    ) : noticeLine ? (
                      <p className="text-small text-ink-2" data-testid="offer-notice-line">
                        {noticeLine}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-4">
                    <TextField
                      label="Claims per customer"
                      inputMode="numeric"
                      value={draft.claimsPerCustomer}
                      onChange={(e) => {
                        set("claimsPerCustomer", e.target.value.replace(/\D/g, "").slice(0, 2));
                      }}
                      hint={
                        minClaims > 1 || !isDraft
                          ? `From ${String(minClaims)} to ${String(OFFER_LIMITS.claimsMax)}; it can go up but not down.`
                          : `From 1 to ${String(OFFER_LIMITS.claimsMax)}.`
                      }
                      error={errors["claimsPerCustomer"]}
                      errorKey={tries}
                      data-testid="offer-claims"
                    />
                    <div className="flex flex-col gap-2">
                      <Switch
                        checked={draft.stockOn}
                        onCheckedChange={(v) => {
                          set("stockOn", v);
                        }}
                        label="Limited stock"
                      />
                      {draft.stockOn ? (
                        <TextField
                          label="How many in total"
                          inputMode="numeric"
                          value={draft.stock}
                          onChange={(e) => {
                            set("stock", e.target.value.replace(/\D/g, "").slice(0, 5));
                          }}
                          hint={
                            offer && offer.claimedCount > 0
                              ? `At least ${String(offer.claimedCount)} (already claimed), up to 10,000.`
                              : "Up to 10,000."
                          }
                          error={errors["stockLimit"]}
                          errorKey={tries}
                          data-testid="offer-stock"
                        />
                      ) : null}
                    </div>
                  </div>
                </Section>
                <Section
                  icon={ImageIcon}
                  title="Offer banner"
                  description="Choose a template or upload your own banner."
                  testId="offer-banner"
                  errorId={errors["banner"] ? `${errorIds}-banner` : undefined}
                >
                  <BannerBuilder
                    shopId={shopId}
                    templateTexts={bannerTexts}
                    mode={draft.bannerMode}
                    spec={draft.spec}
                    upload={draft.upload}
                    errors={errors}
                    errorKey={tries}
                    onMode={(m) => {
                      set("bannerMode", m);
                      setErrors((e) => ({ ...e, banner: undefined }));
                    }}
                    onSpec={(spec) => {
                      set("spec", spec);
                      setErrors((e) => ({
                        ...e,
                        banner: undefined,
                        headline: undefined,
                        subtext: undefined,
                      }));
                    }}
                    onHeadline={(headline) => {
                      setDraft((d) => ({
                        ...d,
                        headlineTouched: true,
                        spec: { ...d.spec, headline },
                      }));
                      setErrors((e) => ({ ...e, headline: undefined, banner: undefined }));
                    }}
                    onUpload={(img) => {
                      set("upload", img);
                      setErrors((e) => ({ ...e, banner: undefined, bannerUploadId: undefined }));
                    }}
                    onBusy={setUploading}
                  />
                  {errors["banner"] ? (
                    <ErrorLine id={`${errorIds}-banner`} testId="offer-banner-error">
                      {errors["banner"]}
                    </ErrorLine>
                  ) : null}
                </Section>
              </div>
            </PlanLock>
            {formError ? (
              <p role="alert" className="text-small text-danger" data-testid="offer-form-error">
                {formError}
              </p>
            ) : null}
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:flex-wrap sm:justify-end">
              <div className="flex justify-center lg:hidden">
                <Button
                  type="button"
                  variant="ghost"
                  icon={<Icon icon={Eye} size={16} />}
                  onClick={() => {
                    setPreviewOpen(true);
                  }}
                  data-testid="offer-preview-open"
                >
                  Preview
                </Button>
              </div>
              {canManage && isLive ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setEnding(true);
                  }}
                  data-testid="offer-end-early"
                >
                  End early
                </Button>
              ) : null}
              {canManage && !isNew && isDraft && formLock === null ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setDeleting(true);
                  }}
                  data-testid="offer-delete-draft"
                >
                  Delete draft
                </Button>
              ) : null}
              {formLock === null && isDraft ? (
                <Button
                  type="button"
                  variant="orbit"
                  celebrate={false}
                  icon={<Icon icon={FileText} size={16} />}
                  loading={stage !== null && stage !== "banner"}
                  disabled={busy}
                  onClick={() => void submit("draft")}
                  data-testid="offer-save-draft"
                >
                  Save draft
                </Button>
              ) : null}
              {formLock === null ? (
                <Button
                  type="button"
                  icon={<Icon icon={Send} size={16} />}
                  loading={busy}
                  disabled={busy}
                  onClick={() => void submit(isDraft ? "publish" : "save")}
                  data-testid="offer-publish"
                >
                  {stage === "banner"
                    ? "Preparing banner…"
                    : isDraft
                      ? drop
                        ? "Publish Drop"
                        : "Publish offer"
                      : "Save changes"}
                </Button>
              ) : null}
            </div>
          </div>
          <aside className="sticky top-24 hidden lg:block" aria-label="Live preview">
            <Card className="flex flex-col gap-4 p-5">
              <SectionHead
                icon={Smartphone}
                title="Live preview"
                description="This is how customers will see your offer."
              />
              {preview}
            </Card>
          </aside>
        </div>
      </fieldset>
      <BottomSheet
        open={previewOpen}
        onClose={() => {
          setPreviewOpen(false);
        }}
        historyBack
        title="Live preview"
        description="This is how customers will see your offer."
      >
        {preview}
      </BottomSheet>
      {offer ? (
        <EndEarlyDialog
          open={ending}
          shopId={shopId}
          offer={{ id: offer.id, title: source?.title ?? draft.title }}
          onClose={() => {
            setEnding(false);
          }}
          onDone={() => {
            setEnding(false);
            toast("The offer has ended.", "success");
            router.push("/dashboard/offers?tab=ended");
          }}
        />
      ) : null}
      {offer ? (
        <DeleteDraftDialog
          open={deleting}
          shopId={shopId}
          offerId={offer.id}
          onClose={() => {
            setDeleting(false);
          }}
          onDone={() => {
            setDeleting(false);
            toast("Draft deleted.", "success");
            router.push("/dashboard/offers?tab=drafts");
          }}
        />
      ) : null}
    </div>
  );
}

/** A shop offer starting at a later time lands under Scheduled. */
function isScheduled(d: Draft, now: Date, country: string | undefined): boolean {
  const start = fromShopFields(d.startDate, d.startTime, country);
  return start !== null && start.getTime() > now.getTime();
}

/** The offer as the form stands, for the preview (a new offer's end is always prefilled). */
function previewOffer(
  d: Draft,
  shop: OfferShop,
  banner: string | null,
  now: Date,
  country: string | undefined,
): OfferBodyData {
  const end =
    d.kind === "daily_drop"
      ? dropEndsAt(now)
      : (fromShopFields(d.endDate, d.endTime, country) ?? now);
  return {
    id: "preview",
    ...(country ? { country } : {}),
    kind: d.kind,
    title: d.title.trim() || "Your offer's title",
    description: d.description.trim() || "What customers get, in a sentence or two.",
    terms: d.terms.trim() || null,
    startsAt: now.toISOString(),
    endsAt: end.toISOString(),
    shopId: "",
    shopCode: "",
    shopName: shop.name || "Your shop",
    shopLogoUrl: shop.logoUrl,
    town: shop.town,
    distanceM: null,
    soldOut: false,
    claimsPerCustomer: Number(d.claimsPerCustomer) || 1,
    stockLimit: d.stockOn ? Number(d.stock) || null : null,
    banner: banner ? { url: banner, srcSet: "" } : null,
  };
}

function Validity({
  draft,
  set,
  errors,
  tries,
  startLocked,
  now,
  country,
}: {
  draft: Draft;
  set: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  errors: FieldErrors;
  tries: number;
  startLocked: boolean;
  now: Date;
  country: string | undefined;
}): React.JSX.Element {
  const startError = useId();
  if (draft.kind === "daily_drop") {
    const ends = dropEndTime(now, country);
    return (
      <div
        className="bg-champagne/50 flex items-start gap-2 rounded-2xl p-4"
        data-testid="offer-drop-times"
      >
        <Icon icon={Zap} size={18} className="text-gold-deep mt-0.5 shrink-0" />
        <p className="text-small">
          {ends ? (
            <>
              <span className="font-semibold">Ends {endLabel(dropEndsAt(now), country)}.</span> A
              Daily Drop starts when you publish it and runs until the next {ends}. You can post one
              a day.
            </>
          ) : (
            <>
              <span className="font-semibold">Ends 23:59 today.</span> A Daily Drop starts when you
              publish it and runs until midnight, UK time. You can post one a day.
            </>
          )}
        </p>
      </div>
    );
  }
  return (
    <div className="@container flex flex-col gap-3" data-testid="offer-validity">
      <span className="text-body font-semibold">
        When it runs ({country && country !== "GB" ? countryName(country) : "UK time"})
      </span>
      <Switch
        checked={draft.startNow}
        onCheckedChange={(v) => {
          set("startNow", v);
        }}
        disabled={startLocked}
        label="Start as soon as it's published"
        errorId={draft.startNow && errors["startsAt"] ? startError : undefined}
      />
      {!draft.startNow ? (
        <div className="grid gap-3 @sm:grid-cols-2">
          <TextField
            label="Valid from"
            type="date"
            value={draft.startDate}
            disabled={startLocked}
            onChange={(e) => {
              set("startDate", e.target.value);
            }}
            error={errors["startsAt"]}
            errorKey={tries}
            data-testid="offer-start-date"
          />
          <TextField
            label="Time"
            type="time"
            value={draft.startTime}
            disabled={startLocked}
            onChange={(e) => {
              set("startTime", e.target.value);
            }}
            data-testid="offer-start-time"
          />
        </div>
      ) : errors["startsAt"] ? (
        <ErrorLine id={startError}>{errors["startsAt"]}</ErrorLine>
      ) : null}
      {startLocked ? <LockedNote>{OFFER_MESSAGES.startLocked}</LockedNote> : null}
      <div className="grid gap-3 @sm:grid-cols-2">
        <TextField
          label="Valid until"
          type="date"
          value={draft.endDate}
          onChange={(e) => {
            set("endDate", e.target.value);
          }}
          error={errors["endsAt"]}
          errorKey={tries}
          data-testid="offer-end-date"
        />
        <TextField
          label="Time"
          type="time"
          value={draft.endTime}
          onChange={(e) => {
            set("endTime", e.target.value);
          }}
          data-testid="offer-end-time"
        />
      </div>
      <p className="text-small text-ink-2">An offer runs for 1 to 30 days.</p>
    </div>
  );
}

function SectionHead({
  icon,
  title,
  description,
  id,
}: {
  icon: typeof Gift;
  title: string;
  description?: string | undefined;
  id?: string;
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-3">
      <span className="bg-champagne text-gold-deep grid size-10 shrink-0 place-items-center rounded-xl">
        <Icon icon={icon} size={20} />
      </span>
      <div className="flex min-w-0 flex-col">
        <h2 id={id} className="text-h3">
          {title}
        </h2>
        {description ? <p className="text-small text-ink-2">{description}</p> : null}
      </div>
    </div>
  );
}

function Section({
  icon,
  title,
  description,
  testId,
  errorId,
  children,
}: {
  icon: typeof Gift;
  title: string;
  description?: string;
  testId: string;
  /** The id of the error about the whole section, while there is one. */
  errorId?: string | undefined;
  children: React.ReactNode;
}): React.JSX.Element {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      aria-describedby={errorId}
      data-testid={testId}
      className="min-w-0"
    >
      <Card className="flex flex-col gap-4 p-4 sm:p-5">
        <SectionHead icon={icon} title={title} description={description} id={id} />
        {children}
      </Card>
    </section>
  );
}

function LockedNote({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <p className="text-small text-ink-2 flex items-start gap-1.5">
      <Icon icon={Lock} size={14} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function ErrorLine({
  children,
  id,
  testId,
}: {
  children: React.ReactNode;
  /** Set when the line belongs to one control, which names it in `errorId`. */
  id?: string;
  testId?: string;
}): React.JSX.Element {
  return (
    <p id={id} role="alert" className="text-small text-danger" data-testid={testId}>
      {children}
    </p>
  );
}

function DeleteDraftDialog({
  open,
  shopId,
  offerId,
  onClose,
  onDone,
}: {
  open: boolean;
  shopId: string;
  offerId: string;
  onClose: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await callAction(() => deleteDraftOfferAction({ shopId, offerId }));
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      onDone();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Delete this draft?"
      description="It hasn't been published, so no customer has seen it."
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row-reverse">
          <Button
            variant="destructive"
            block
            loading={busy}
            onClick={() => void remove()}
            data-testid="offer-delete-confirm"
          >
            Delete draft
          </Button>
          <Button variant="ghost" block onClick={onClose}>
            Keep it
          </Button>
        </div>
      }
    >
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </Modal>
  );
}
