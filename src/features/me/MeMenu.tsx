import {
  Bookmark,
  Gift,
  LifeBuoy,
  MonitorSmartphone,
  Receipt,
  ShieldCheck,
  Store,
  UserPen,
} from "lucide-react";
import { Card } from "@/components/ui/Card";
import { InstallRow } from "@/features/install/InstallRow";
import { MenuRow } from "./MenuRow";

/**
 * Me's menu (P5-01, DESIGN §15 screen 12): the account (profile, devices, privacy and data), what the customer has
 * across shops (receipts, saved offers, their Market listings while the Market is on, inviting a friend) and help.
 * Receipts and invites live on each shop's page (P2-10, P3-11), so those rows open the Wallet (DECISIONS 14 Dec
 * "P5-01 step D"). Install app (P5-03) shows only where this browser can install.
 */
export function AccountMenu(): React.JSX.Element {
  return (
    <Card className="flex flex-col gap-1 p-5 sm:p-6" data-testid="me-account">
      <h2 className="text-h3 pb-2">Account</h2>
      <MenuRow
        href="/me/profile"
        icon={UserPen}
        title="Edit profile"
        detail="Name, phone number and birthday"
        testId="me-edit-profile"
      />
      <MenuRow
        href="/me/security"
        icon={MonitorSmartphone}
        title="Signed-in devices"
        detail="Where you're signed in, and signing out"
      />
      <MenuRow
        href="/me/privacy"
        icon={ShieldCheck}
        title="Privacy and data"
        detail="Get a copy of your data, or delete your account"
        testId="me-privacy"
      />
      <InstallRow />
    </Card>
  );
}

export function ActivityMenu({ market }: { market: boolean }): React.JSX.Element {
  return (
    <Card className="flex flex-col gap-1 p-5 sm:p-6" data-testid="me-activity">
      <h2 className="text-h3 pb-2">Your shops</h2>
      <MenuRow
        href="/wallet"
        icon={Receipt}
        title="Receipts"
        detail="On each shop's page in your Wallet, with a PDF to download"
      />
      <MenuRow
        href="/offers/saved"
        icon={Bookmark}
        title="Saved offers"
        detail="Offers you saved and claimed"
      />
      {market ? (
        <MenuRow
          href="/market/mine"
          icon={Store}
          title="My listings"
          detail="What you're selling on the Market"
        />
      ) : null}
      <MenuRow
        href="/wallet"
        icon={Gift}
        title="Refer a friend"
        detail="Invite a friend from a shop's page in your Wallet"
      />
    </Card>
  );
}

export function HelpRow(): React.JSX.Element {
  return (
    <Card className="flex flex-col p-5 sm:p-6" data-testid="me-help">
      <MenuRow
        href="/help"
        icon={LifeBuoy}
        title="Help and policies"
        detail="Common questions, our policies, contact"
      />
    </Card>
  );
}
