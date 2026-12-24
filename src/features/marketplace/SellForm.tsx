"use client";

import { Building2, Eye, User } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Icon } from "@/components/ui/Icon";
import { RadioGroup } from "@/components/ui/Radio";
import { Select } from "@/components/ui/Select";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { PolicyLinkNewTab } from "@/features/legal/PolicyLinkNewTab";
import { callAction } from "@/features/offers/call-action";
import type { MarketplaceCategory } from "@/lib/content-settings";
import { MARKETPLACE_RULES_PATH, PROHIBITED_ITEMS_PATH } from "@/lib/legal-paths";
import { AREA_MAX } from "@/lib/marketplace/area";
import {
  BUSINESS_ADDRESS_MAX,
  BUSINESS_NAME_MAX,
  DESCRIPTION_MAX,
  priceLabel,
  type SellerType,
  TITLE_MAX,
} from "@/lib/marketplace/listing-fields";
import { type Currency, CURRENCY_INFO } from "@/lib/money";
import { useHydrated } from "@/lib/use-hydrated";
import { createListingAction, editListingAction } from "./actions";
import { ListingCard, SellerTypeBadge } from "./ListingCard";
import { PhotoSlots } from "./PhotoSlots";
import {
  charCount,
  fieldErrorsOf,
  listingPayload,
  parsePrice,
  type SellDraft,
  type SellPhoto,
} from "./sell-model";
import { categoryLabel } from "./view";

const SELLER_TYPES = [
  { value: "private", label: "Private seller", description: "Selling as an individual" },
  { value: "business", label: "Business", description: "Selling for a business" },
] as const;

/** What the server said about one field, under the field's own name in the form. */
type Errors = Partial<Record<keyof SellDraft | "photoIds" | "pricePence", string>>;

/**
 * The sell form, screen 11 (DESIGN §15: photo slots, the form, seller type, the Rules box, Publish; on a desktop the
 * form sits left and a live preview right). Create and edit share it: an edit starts from the listing's values and
 * its version (a stale tab's save is refused with "changed elsewhere"), never receives the contact number (blank
 * keeps the one given) and asks for the Rules box again on every save. The server decides everything; the form only
 * keeps what was typed and shows the server's words beside each field.
 */
export function SellForm({
  categories,
  initial,
  edit,
  currencies = [],
  now,
}: {
  categories: readonly MarketplaceCategory[];
  initial: SellDraft;
  /** DI-03: the currencies a new listing may be priced in; the field shows only when there is a choice. */
  currencies?: readonly Currency[];
  /** Editing one of the seller's listings: its id and the version this form read. */
  edit?: { listingId: string; version: number };
  now: number;
}): React.JSX.Element {
  const router = useRouter();
  // KI-137: the form's state is React's; a field typed or a photo picked before hydration would be lost.
  const hydrated = useHydrated();
  const [draft, setDraft] = useState<SellDraft>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const set = <K extends keyof SellDraft>(key: K, value: SellDraft[K]): void => {
    setDraft((d) => ({ ...d, [key]: value }));
    // A field the seller changes drops its old message (the next save asks the server again).
    const names: readonly string[] =
      key === "price"
        ? ["price", "pricePence"]
        : key === "currency"
          ? ["currency", "price", "pricePence", "phone", "area"]
          : key === "photos"
            ? ["photoIds"]
            : [key];
    setErrors((e) =>
      names.some((n) => n in e)
        ? Object.fromEntries(Object.entries(e).filter(([k]) => !names.includes(k)))
        : e,
    );
  };
  const onAdd = useCallback((photo: SellPhoto) => {
    setDraft((d) => ({ ...d, photos: [...d.photos, photo] }));
    setErrors(({ photoIds: _gone, ...rest }) => rest);
  }, []);
  const onBusy = useCallback((b: boolean) => {
    setUploading(b);
  }, []);

  async function submit(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || uploading) return;
    setBusy(true);
    setFormError(null);
    const body = listingPayload(draft, edit);
    const res = await callAction(() =>
      edit ? editListingAction(body) : createListingAction(body),
    );
    setBusy(false);
    if (!res.ok) {
      const fields = fieldErrorsOf(res.error.fieldErrors);
      setErrors(fields);
      setTries((n) => n + 1);
      if (Object.keys(fields).length === 0) setFormError(res.error.message);
      return;
    }
    setErrors({});
    if (edit)
      toast(
        res.data.status === "pending_review"
          ? "Your changes are saved. Your listing is under review: buyers see it once it's checked."
          : "Your changes are saved.",
        "success",
      );
    else if (res.data.status === "pending_review")
      toast("Your listing is under review. It goes live once it's checked.", "success");
    else toast("Your listing is live.", "success");
    router.push("/market/mine");
  }

  const price = parsePrice(draft.price, draft.currency);
  const { sign } = CURRENCY_INFO[draft.currency];
  const priceError = errors.pricePence ?? errors.price;
  const business = draft.sellerType === "business";
  const firstPhoto = draft.photos[0];
  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start lg:gap-8">
      <Card className="flex flex-col gap-5 p-5 sm:p-6">
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => void submit(e)}
          data-testid="sell-form"
        >
          <fieldset
            disabled={!hydrated}
            data-hydrating={hydrated ? undefined : ""}
            data-sell-form=""
            className="contents"
          >
            <PhotoSlots
              photos={draft.photos}
              onAdd={onAdd}
              onChange={(next) => {
                set("photos", next);
              }}
              onBusy={onBusy}
              error={errors.photoIds}
            />
            <TextField
              label="Title"
              name="title"
              value={draft.title}
              maxLength={TITLE_MAX * 2}
              onChange={(e) => {
                set("title", e.target.value);
              }}
              hint={`${String(charCount(draft.title))} / ${String(TITLE_MAX)}`}
              error={errors.title}
              errorKey={tries}
              autoComplete="off"
              data-testid="sell-title"
            />
            <TextArea
              label="Description"
              name="description"
              rows={5}
              value={draft.description}
              maxLength={DESCRIPTION_MAX * 2}
              onChange={(e) => {
                set("description", e.target.value);
              }}
              hint={`${String(charCount(draft.description))} / ${DESCRIPTION_MAX.toLocaleString("en-GB")}`}
              error={errors.description}
              errorKey={tries}
              data-testid="sell-description"
            />
            <div className="grid gap-5 sm:grid-cols-2">
              {!edit && currencies.length > 1 ? (
                <Select
                  label="Currency"
                  name="currency"
                  className="sm:col-span-2"
                  value={draft.currency}
                  options={currencies.map((c) => ({
                    value: c,
                    label: `${CURRENCY_INFO[c].name} (${CURRENCY_INFO[c].sign})`,
                  }))}
                  onChange={(e) => {
                    const picked = currencies.find((c) => c === e.target.value);
                    if (picked) set("currency", picked);
                  }}
                  hint="You can't change it after you publish."
                  error={errors.currency}
                  errorKey={tries}
                  data-testid="sell-currency"
                />
              ) : null}
              <TextField
                label={`Price (${sign})`}
                name="price"
                inputMode="decimal"
                value={draft.price}
                onChange={(e) => {
                  set("price", e.target.value);
                }}
                hint="Enter 0 to give it away free."
                error={priceError}
                errorKey={tries}
                autoComplete="off"
                data-testid="sell-price"
              />
              <Select
                label="Category"
                name="category"
                value={draft.category}
                placeholder="Choose a category"
                options={categories.map((c) => ({ value: c.slug, label: c.label }))}
                onChange={(e) => {
                  set("category", e.target.value);
                }}
                error={errors.category}
                errorKey={tries}
                data-testid="sell-category"
              />
              <TextField
                label="Contact number"
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={draft.phone}
                onChange={(e) => {
                  set("phone", e.target.value);
                }}
                hint={
                  edit
                    ? "Leave blank to keep the number you gave. Buyers see it only when they tap Reveal number."
                    : "Buyers see it only when they tap Reveal number."
                }
                error={errors.phone}
                errorKey={tries}
                data-testid="sell-phone"
              />
              <TextField
                label="Area"
                name="area"
                value={draft.area}
                onChange={(e) => {
                  set("area", e.target.value);
                }}
                // DI-03: a price in another currency is a seller outside the UK: no postcode district to give.
                hint={
                  draft.currency === "GBP"
                    ? "A town or postcode district, like Camden or NW1. Never your full address."
                    : "Your town or district. Never your full address."
                }
                // Room to paste and see the "too long" words (QA Q5), as the other fields allow twice their limit.
                maxLength={AREA_MAX * 2}
                error={errors.area}
                errorKey={tries}
                autoComplete="off"
                data-testid="sell-area"
              />
            </div>
            <Checkbox
              label="Hide my number"
              description="Buyers see that you've hidden it instead of Reveal number. You can change this any time in My listings."
              checked={draft.phoneHidden}
              onCheckedChange={(v) => {
                set("phoneHidden", v);
              }}
              error={errors.phoneHidden}
              data-testid="sell-phone-hidden"
            />
            <RadioGroup<SellerType>
              variant="cards"
              label="Seller type"
              name="sellerType"
              options={SELLER_TYPES}
              value={draft.sellerType}
              onChange={(v) => {
                set("sellerType", v);
              }}
              error={errors.sellerType}
            />
            {business ? (
              <div className="grid gap-5 sm:grid-cols-2" data-testid="sell-business">
                <TextField
                  label="Business name"
                  name="businessName"
                  value={draft.businessName}
                  maxLength={BUSINESS_NAME_MAX * 2}
                  onChange={(e) => {
                    set("businessName", e.target.value);
                  }}
                  hint="Shown on your listing."
                  error={errors.businessName}
                  errorKey={tries}
                  autoComplete="organization"
                />
                <TextField
                  label="Business address"
                  name="businessAddress"
                  value={draft.businessAddress}
                  maxLength={BUSINESS_ADDRESS_MAX * 2}
                  onChange={(e) => {
                    set("businessAddress", e.target.value);
                  }}
                  hint="Shown on your listing, as every business seller must."
                  error={errors.businessAddress}
                  errorKey={tries}
                  autoComplete="street-address"
                />
              </div>
            ) : null}
            <Checkbox
              label="I agree to the Marketplace Rules"
              description="List only things you own and may sell, describe them honestly, and never ask a buyer to pay in advance."
              checked={draft.rulesAccepted}
              onCheckedChange={(v) => {
                set("rulesAccepted", v);
              }}
              error={errors.rulesAccepted}
              aria-describedby="sell-rules-links"
              data-testid="sell-rules"
            />
            <p
              id="sell-rules-links"
              className="text-small text-ink-2 -mt-2 pl-[calc(var(--chk-box,28px)+var(--chk-gap,14px))]"
            >
              Read the{" "}
              <PolicyLinkNewTab href={MARKETPLACE_RULES_PATH} testId="sell-rules-link">
                Marketplace Rules
              </PolicyLinkNewTab>{" "}
              and the{" "}
              <PolicyLinkNewTab href={PROHIBITED_ITEMS_PATH} testId="sell-prohibited-link">
                Prohibited items
              </PolicyLinkNewTab>{" "}
              list.
            </p>
            {formError ? (
              <p role="alert" className="text-body text-danger" data-testid="sell-error">
                {formError}
              </p>
            ) : null}
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
              <TransitionLink
                href={edit ? "/market/mine" : "/market"}
                prefetch={false}
                className={buttonClasses({ variant: "ghost" })}
              >
                Cancel
              </TransitionLink>
              <Button type="submit" loading={busy} disabled={uploading} data-testid="sell-submit">
                {edit ? "Save changes" : "Publish listing"}
              </Button>
            </div>
            {uploading ? (
              <p className="text-small text-ink-2 sm:text-right">
                Wait for your photos to finish uploading.
              </p>
            ) : null}
          </fieldset>
        </form>
      </Card>
      <aside
        className="hidden flex-col gap-4 lg:sticky lg:top-6 lg:flex"
        aria-label="Listing preview"
        data-testid="sell-preview"
      >
        <h2 className="text-h3 inline-flex items-center gap-2">
          <Icon icon={Eye} size={20} /> Listing preview
        </h2>
        <div className="max-w-[300px]">
          <ListingCard
            preview
            now={now}
            priceText={price === null ? sign : priceLabel(price, draft.currency)}
            listing={{
              id: edit?.listingId ?? "preview",
              title: draft.title.trim() || "Your title",
              pricePence: price ?? 0,
              category: draft.category,
              areaLabel: draft.area.trim() || "Your area",
              sellerType: draft.sellerType,
              sellerName: "",
              postedAt: new Date(now).toISOString(),
              expiresAt: new Date(now + 1).toISOString(),
              distanceM: null,
              photo: firstPhoto
                ? { url: firstPhoto.url, srcSet: "", width: 640, height: 480 }
                : null,
            }}
          />
        </div>
        <Card className="flex flex-col gap-2 p-5">
          <p className="text-small text-ink-2">
            {draft.category ? categoryLabel(draft.category, categories) : "No category yet"}
          </p>
          <p className="text-body [overflow-wrap:anywhere] whitespace-pre-line">
            {draft.description.trim() || "Your description shows here."}
          </p>
          <span className="inline-flex items-center gap-2 pt-1">
            <SellerTypeBadge type={draft.sellerType} />
            {business && draft.businessName.trim() ? (
              <span className="text-small inline-flex items-center gap-1">
                <Icon icon={Building2} size={14} /> {draft.businessName.trim()}
              </span>
            ) : !business ? (
              <span className="text-small text-ink-2 inline-flex items-center gap-1">
                <Icon icon={User} size={14} /> Your first name and initial
              </span>
            ) : null}
          </span>
        </Card>
      </aside>
    </div>
  );
}
