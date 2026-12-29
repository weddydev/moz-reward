import { ChevronLeft } from "lucide-react";
import { Suspense } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { FreshSignIn } from "@/features/me/FreshSignIn";
import { ProfileEdit } from "@/features/me/ProfileForm";
import { countryInText } from "@/lib/countries";
import { isPrivilegedUser } from "@/server/auth/privileged";
import { requireCustomer } from "@/server/authz";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { gateCustomerRoute } from "@/server/portal/gate";
import { ownAccountEmail, readOwnProfile } from "@/server/repos/profiles";
import { phoneForEdit } from "@/server/services/phone";
import { PROFILE_MESSAGES } from "@/server/services/profile";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Edit profile" };

const PATH = "/me/profile";

/**
 * Me → Edit profile (P5-01 plan §4 [6]; PRODUCT §17): name, mobile and birthday, prefilled with the customer's own
 * profile (the phone decrypted for its owner only, SECURITY §7). Without a profile (never joined a shop) there is
 * nothing to edit yet. Per-shop marketing consent is in Notifications and offers (C-55).
 */
export default async function EditProfilePage(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/me/profile");
  const scope = await requireCustomer(principal);
  const [profile, account, countries, team] = await Promise.all([
    readOwnProfile(scope),
    ownAccountEmail(scope),
    shopCountriesForRequest(),
    // The session hook's own rule (inactive team rows count too): who can't sign in with an email link.
    isPrivilegedUser(scope.userId),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 pt-6 pb-10 lg:pt-10">
      <TransitionLink
        href="/me"
        direction="back"
        className="hit-44 text-small text-ink-2 inline-flex items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Me
      </TransitionLink>
      <h1 className="text-h1">Edit profile</h1>
      {profile ? (
        <Suspense fallback={null}>
          <ProfileEdit
            initial={{
              fullName: profile.fullName,
              phone: profile.phoneE164 ? phoneForEdit(profile.phoneE164) : "",
              day: profile.birthday ? String(profile.birthday.day) : "",
              month: profile.birthday ? String(profile.birthday.month) : "",
            }}
            phoneHome={countries.length > 1 ? countryInText("GB") : null}
            signInAgain={
              account ? (
                <FreshSignIn
                  email={account.email}
                  returnTo={PATH}
                  reason={PROFILE_MESSAGES.phoneReauth}
                  team={team}
                />
              ) : null
            }
          />
        </Suspense>
      ) : (
        <Card>
          <EmptyState title="No profile yet" message={PROFILE_MESSAGES.noProfile} />
        </Card>
      )}
      <p className="text-small text-ink-2">
        Which shops may send you offers is in{" "}
        <TransitionLink
          href="/notifications/settings"
          direction="forward"
          className="hit-44 font-semibold underline underline-offset-2"
        >
          Notifications and offers
        </TransitionLink>
        .
      </p>
    </div>
  );
}
