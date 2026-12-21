"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { RadioGroup } from "@/components/ui/Radio";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import { ADMIN_CODE_HINT } from "@/lib/mobile-copy";
import { findRecoveryShopsAction, openRecoveryAction, type RecoveryShopOption } from "./actions";

/**
 * "Move an account to a new email" (P2-13, PRODUCT §16 lost access; plan §4 "Open"). It lives on the lookup page,
 * not on a customer's page: the customer gives the three proofs (member ID, mobile, last shop visited), so the admin
 * types what they say rather than copying it from the page. Any mismatch gets one generic answer. On success the new
 * address gets a confirmation link and the admin lands on the customer's page, where a second admin approves.
 */

type Fields = "memberId" | "phone" | "shopId" | "newEmail";
type Errors = Partial<Record<Fields | "form", string | undefined>>;

const EMPTY = { memberId: "", phone: "", newEmail: "" };

export function OpenRecovery({
  phonesAbroad = false,
}: {
  /** DI-02: a number from a demo country is a proof too, with its country code. */
  phonesAbroad?: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(EMPTY);
  const [shopQuery, setShopQuery] = useState("");
  const [shops, setShops] = useState<RecoveryShopOption[] | null>(null);
  const [shopId, setShopId] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const formId = useId();

  function reset(): void {
    setValues(EMPTY);
    setShopQuery("");
    setShops(null);
    setShopId("");
    setErrors({});
  }

  function set(field: keyof typeof EMPTY, value: string): void {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined, form: undefined }));
  }

  async function findShops(): Promise<void> {
    if (shopQuery.trim().length < 2) {
      setErrors((e) => ({
        ...e,
        shopId: "Type at least 2 letters of the shop's name, or its code.",
      }));
      setTries((n) => n + 1);
      return;
    }
    setSearching(true);
    try {
      const sent = await withNetworkGuard(() => findRecoveryShopsAction({ q: shopQuery }));
      const res = sent.ok ? sent.value : { ok: false as const, error: { message: sent.message } };
      if (!res.ok) {
        setErrors((e) => ({ ...e, shopId: res.error.message }));
        setTries((n) => n + 1);
        return;
      }
      setShops(res.data);
      setShopId(res.data.length === 1 ? (res.data[0]?.id ?? "") : "");
      setErrors((e) => ({ ...e, shopId: undefined }));
    } finally {
      setSearching(false);
    }
  }

  async function send(): Promise<void> {
    setBusy(true);
    try {
      const sent = await withNetworkGuard(() => openRecoveryAction({ ...values, shopId }));
      if (!sent.ok) {
        setErrors({ form: sent.message });
        setTries((n) => n + 1);
        return;
      }
      const res = sent.value;
      if (!res.ok) {
        const f = res.error.fieldErrors ?? {};
        const next: Errors = {
          memberId: f["memberId"]?.[0],
          phone: f["phone"]?.[0],
          shopId: f["shopId"]?.[0],
          newEmail: f["newEmail"]?.[0],
        };
        if (!Object.values(next).some(Boolean)) next.form = res.error.message;
        setErrors(next);
        setTries((n) => n + 1);
        return;
      }
      setOpen(false);
      reset();
      toast("Recovery opened. We've emailed a confirmation link to the new address.", "success");
      router.push(`/admin/customers/${res.data.userId}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size={46}
        celebrate={false}
        className="self-start"
        onClick={() => {
          setOpen(true);
        }}
        data-testid="recovery-open"
      >
        Move an account to a new email
      </Button>
      <ResponsiveDialog
        open={open}
        onClose={() => {
          setOpen(false);
          reset();
        }}
        title="Move an account to a new email"
        description="For a customer who lost access to their email or Google account. Type what they tell you: their member ID, mobile number and the last shop they visited. A second admin approves it, then the old address has 72 hours to stop it."
        initialFocus={first}
        footer={
          <Button
            block
            type="submit"
            form={formId}
            celebrate={false}
            loading={busy}
            data-testid="recovery-open-submit"
          >
            Open recovery
          </Button>
        }
      >
        <form
          id={formId}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void send();
          }}
        >
          {errors.form ? (
            <p role="alert" className="text-body text-danger" data-testid="recovery-open-error">
              {errors.form}
            </p>
          ) : null}
          <TextField
            ref={first}
            label="Member ID"
            autoComplete="off"
            maxLength={12}
            value={values.memberId}
            onChange={(e) => {
              set("memberId", e.target.value);
            }}
            error={errors.memberId}
            errorKey={tries}
            data-testid="recovery-member-id"
          />
          <TextField
            label="Mobile number"
            hint={phonesAbroad ? ADMIN_CODE_HINT : undefined}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            maxLength={20}
            value={values.phone}
            onChange={(e) => {
              set("phone", e.target.value);
            }}
            error={errors.phone}
            errorKey={tries}
            data-testid="recovery-phone"
          />
          <div className="flex flex-col gap-2">
            <TextField
              label="Last shop visited"
              hint="Its name or shop code"
              autoComplete="off"
              maxLength={80}
              value={shopQuery}
              onChange={(e) => {
                setShopQuery(e.target.value);
                setShops(null);
                setShopId("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void findShops();
                }
              }}
              error={errors.shopId}
              errorKey={tries}
              data-testid="recovery-shop-search"
            />
            <Button
              type="button"
              variant="ghost"
              size={46}
              celebrate={false}
              className="self-start"
              loading={searching}
              onClick={() => void findShops()}
              data-testid="recovery-shop-find"
            >
              Find shop
            </Button>
            {shops && shops.length === 0 ? (
              <p className="text-small text-ink-2" data-testid="recovery-shop-none">
                No shop matches that. Try part of the name.
              </p>
            ) : null}
            {shops && shops.length > 0 ? (
              <RadioGroup
                label="Choose the shop"
                name="recovery-shop"
                value={shopId}
                onChange={(v) => {
                  setShopId(v);
                  setErrors((e) => ({ ...e, shopId: undefined, form: undefined }));
                }}
                options={shops.map((s) => ({
                  value: s.id,
                  label: s.name,
                  description: [s.town, s.code].filter(Boolean).join(" · "),
                }))}
              />
            ) : null}
          </div>
          <TextField
            label="New email address"
            type="email"
            autoComplete="off"
            maxLength={254}
            value={values.newEmail}
            onChange={(e) => {
              set("newEmail", e.target.value);
            }}
            error={errors.newEmail}
            errorKey={tries}
            data-testid="recovery-new-email"
          />
        </form>
      </ResponsiveDialog>
    </>
  );
}
